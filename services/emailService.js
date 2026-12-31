/**
 * THULIRVA Agro & Dairy — Centralized Enterprise Email Service
 * 
 * Single source of truth for all transactional email delivery across the Thulirva ecosystem:
 * - Customer Website & Web Authentication
 * - Customer Flutter App
 * - Admin Console & Management Portal
 * - Delivery Partner Care & Mobile App
 * - Customer Support & Helpdesk Ticket System
 * 
 * Connects directly to the Thulirva VPS Mail Server (mail.thulirva.com / 15.235.251.225)
 * Features dual-port fallback (port 25 / port 587 STARTTLS), connection verification,
 * high-fidelity responsive HTML templates, and zero exposure of credentials to clients.
 */

const nodemailer = require("nodemailer");
const path = require("path");
const fs = require("fs");

class EmailService {
    constructor() {
        this.primaryTransporter = null;
        this.fallbackTransporter = null;
        this.activeTransporter = null;
        this.isInitialized = false;

        this.config = {
            host: process.env.SMTP_HOST || "mail.thulirva.com",
            port: parseInt(process.env.SMTP_PORT || "587", 10),
            secure: process.env.SMTP_SECURE === "true",
            requireTLS: process.env.SMTP_REQUIRE_TLS !== "false",
            user: process.env.SMTP_USER || "noreply@thulirva.com",
            pass: process.env.SMTP_PASS || "65284b3a049058d55b9ea557e10a8f0d",
            fromName: process.env.SMTP_FROM_NAME || "Thulirva",
            fromEmail: process.env.SMTP_FROM_EMAIL || "noreply@thulirva.com",
            replyTo: process.env.SMTP_REPLY_TO || "support@thulirva.com",
            vpsIp: "15.235.251.225"
        };
    }

    /**
     * Builds a Nodemailer transporter for a given host and port
     */
    _buildTransporter(host, port, secure = false) {
        const transportOpts = {
            host,
            port,
            secure, // false for port 587 (STARTTLS)
            requireTLS: port === 587 || this.config.requireTLS,
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 20000,
            tls: {
                rejectUnauthorized: false
            }
        };

        if (this.config.user && this.config.pass) {
            transportOpts.auth = {
                user: this.config.user,
                pass: this.config.pass
            };
        }

        return nodemailer.createTransport(transportOpts);
    }

    /**
     * Get or create active transporter with automatic fallback.
     * Prioritizes submission port 587 with STARTTLS for secure authenticated relay.
     * If DNS resolution encounters latency or fails, falls back to direct VPS IP on port 587.
     */
    async getTransporter(forceRefresh = false) {
        if (this.activeTransporter && !forceRefresh) {
            return this.activeTransporter;
        }

        const primaryPort = this.config.port || 587;
        this.primaryTransporter = this._buildTransporter(this.config.host, primaryPort, this.config.secure);

        try {
            await this.primaryTransporter.verify();
            console.log(`✓ [SMTP] Connected to authenticated mail server at ${this.config.host}:${primaryPort}`);
            this.activeTransporter = this.primaryTransporter;
            return this.activeTransporter;
        } catch (err) {
            console.warn(`[SMTP NOTICE] Connection to ${this.config.host}:${primaryPort} failed (${err.message}). Testing direct VPS IP fallback...`);

            // Direct VPS IP fallback on port 587
            const fallbackPort = primaryPort === 25 ? 587 : primaryPort;
            this.fallbackTransporter = this._buildTransporter(this.config.vpsIp, fallbackPort, false);
            try {
                await this.fallbackTransporter.verify();
                console.log(`✓ [SMTP] Connected to Thulirva VPS mail server directly at ${this.config.vpsIp}:${fallbackPort}`);
                this.activeTransporter = this.fallbackTransporter;
                return this.activeTransporter;
            } catch (fbErr) {
                console.error(`[SMTP FATAL] Direct VPS fallback also failed: ${fbErr.message}`);
                // Return primary so callers receive descriptive error
                return this.primaryTransporter;
            }
        }
    }

    /**
     * Diagnostic connection test
     */
    async verifyConnection() {
        try {
            const transporter = await this.getTransporter();
            await transporter.verify();
            return {
                success: true,
                host: this.config.host,
                sender: this.config.fromEmail,
                status: "operational"
            };
        } catch (err) {
            return {
                success: false,
                host: this.config.host,
                error: err.message
            };
        }
    }

    /**
     * Core Mail Dispatcher
     */
    async sendMail({ to, subject, html, text, from = null, replyTo = null, attachments = [] }) {
        if (!to) {
            throw new Error("Recipient email address ('to') is required.");
        }

        const fromAddress = from || `"${this.config.fromName}" <${this.config.fromEmail}>`;
        const replyToAddress = replyTo || this.config.replyTo;

        const mailOptions = {
            from: fromAddress,
            to: Array.isArray(to) ? to.join(", ") : to,
            replyTo: replyToAddress,
            subject: subject || "Notification from Thulirva",
            text: text || "",
            html: html || text,
            attachments
        };

        let transporter = await this.getTransporter();

        try {
            const info = await transporter.sendMail(mailOptions);
            console.log(`✉ [SMTP DISPATCH] Sent to ${to} | Subject: "${subject}" | MsgId: ${info.messageId}`);
            return {
                success: true,
                messageId: info.messageId,
                response: info.response
            };
        } catch (err) {
            console.warn(`[SMTP NOTICE] Initial send to ${to} failed (${err.message}). Retrying with fresh connection...`);
            this.activeTransporter = null;
            try {
                transporter = await this.getTransporter(true);
                const info = await transporter.sendMail(mailOptions);
                console.log(`✉ [SMTP DISPATCH RETRY] Sent to ${to} | Subject: "${subject}" | MsgId: ${info.messageId}`);
                return {
                    success: true,
                    messageId: info.messageId,
                    response: info.response
                };
            } catch (retryErr) {
                console.error(`❌ [SMTP ERROR] Failed to send email to ${to}:`, retryErr.message);
                if (retryErr.response) {
                    console.error(`❌ [SMTP SERVER RESPONSE] Code: ${retryErr.responseCode} | Details: ${retryErr.response}`);
                }
                this.activeTransporter = null;
                throw new Error(`Email delivery failed via Thulirva mail server: ${retryErr.message}`);
            }
        }
    }

    /* =========================================================================
       BRANDED EMAIL TEMPLATES
       ========================================================================= */

    /**
     * Wrap content in the official Thulirva brand email layout (Service-aware)
     */
    _wrapTemplate({ title, preheader, bodyHtml, serviceType = "daily_essentials" }) {
        const isMeat = serviceType === "meat_seafood";
        const logoUrl = isMeat
            ? "https://thulirva.com/assets/images/kari_and_catch_logo.png"
            : "https://thulirva.com/assets/images/thulirva_emblem.png";
        const logoBg = isMeat ? "#F8F5EC" : "#FFFFFF";
        const headerBg = isMeat ? "#111111" : "#174B36";
        const borderAccent = isMeat ? "#D6A85F" : "#EADBBE";
        const pageBg = isMeat ? "#F8F5EC" : "#F8F7EE";
        const footerBg = isMeat ? "#191919" : "#FAF7EE";
        const footerHeading = isMeat ? "#D6A85F" : "#123F2B";
        const footerText = isMeat ? "#BDB8AC" : "#64748B";
        const footerSub = isMeat ? "#8E897E" : "#A0AEC0";
        const brandTitle = isMeat ? "Kari &amp; Catch" : "THULIRVA Daily Essentials";
        const brandLegal = isMeat ? "Kari &amp; Catch — Fresh Meat &amp; Seafood" : "Thulirva Agro &amp; Dairy Products";
        const brandCare = isMeat ? "Kari &amp; Catch Customer Care &amp; Support" : "Thulirva Customer Care &amp; Support";
        const brandSubtitle = isMeat
            ? "Fresh Cuts &bull; Hygienically Cleaned &bull; Scheduled Pre-Order"
            : "Rooted in Nature &bull; Pure Goodness";
        const replyTo = isMeat ? "support@kariandcatch.com" : this.config.replyTo;

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title || brandTitle}</title>
    <link href="https://fonts.googleapis.com/css2?family=DM+Serif+Display:ital@0;1&family=Manrope:wght@400;500;600;700&family=Noto+Sans+Tamil:wght@400;500;600;700&display=swap" rel="stylesheet">
</head>
<body style="margin: 0; padding: 0; background-color: ${pageBg}; font-family: 'Manrope', 'Noto Sans Tamil', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; color: #1F2A2C;">
    <!-- Preheader text for inbox preview -->
    <div style="display: none; max-height: 0px; overflow: hidden;">
        ${preheader || title}
    </div>

    <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: ${pageBg}; padding: 32px 14px;">
        <tr>
            <td align="center">
                <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 540px; background-color: #ffffff; border-radius: 18px; border: 1px solid ${borderAccent}; box-shadow: 0 4px 24px rgba(18, 63, 70, 0.08); overflow: hidden;">
                    
                    <!-- Service-Specific Brand Header -->
                    <tr>
                        <td align="center" style="background-color: ${headerBg}; padding: 26px 20px; border-bottom: 3px solid ${borderAccent};">
                            <div style="display:inline-block;background-color:${logoBg};border:2px solid ${borderAccent};border-radius:14px;padding:6px 10px;">
                                <img src="${logoUrl}" alt="${brandTitle}" style="max-height: 58px; width: auto; display: block; object-fit: contain;" />
                            </div>
                            <div style="color: ${isMeat ? '#F8F4E9' : '#FFFFFF'}; font-size: 16px; font-weight: 700; margin-top: 10px; letter-spacing: 0.3px;">
                                ${brandTitle}
                            </div>
                            <div style="color: ${isMeat ? '#D6A85F' : '#F5F5EF'}; font-size: 11px; font-weight: 600; letter-spacing: 1.5px; text-transform: uppercase; margin-top: 6px; opacity: 0.92;">
                                ${brandSubtitle}
                            </div>
                        </td>
                    </tr>

                    <!-- Body Content -->
                    <tr>
                        <td style="padding: 34px 28px 24px;">
                            ${bodyHtml}
                        </td>
                    </tr>

                    <!-- Brand Footer -->
                    <tr>
                        <td style="background-color: ${footerBg}; padding: 22px 28px; border-top: 1px solid ${borderAccent}; text-align: center;">
                            <p style="color: ${footerHeading}; font-size: 13.5px; font-weight: 700; margin: 0 0 4px;">
                                ${brandCare}
                            </p>
                            <p style="color: ${footerText}; font-size: 12px; margin: 0 0 10px;">
                                Padur Delivery Hub • Chennai &amp; Kanchipuram
                            </p>
                            <p style="color: ${footerText}; font-size: 11.5px; margin: 0;">
                                Questions? Reach out to us at <a href="mailto:${replyTo}" style="color: ${footerHeading}; font-weight: 600; text-decoration: underline;">${replyTo}</a>
                            </p>
                            <p style="color: ${footerSub}; font-size: 10.5px; margin: 10px 0 0;">
                                © 2026 ${brandLegal}. All rights reserved.
                            </p>
                        </td>
                    </tr>

                </table>
            </td>
        </tr>
    </table>
</body>
</html>`;
    }

    /**
     * Send Branded 6-Digit Verification / Reset OTP Email
     */
    async sendOtpEmail({ to, name = "Customer", otp, purpose = "Verification", expiryMinutes = 5 }) {
        const formattedOtp = otp.split("").join("  ");
        const subject = `${otp} is your Thulirva ${purpose} Code`;

        const bodyHtml = `
            <h2 style="color: #123F2B; font-size: 22px; font-weight: 800; margin: 0 0 14px; text-align: left;">
                ${purpose === "Password Reset" ? "Reset Your Password" : "Verify Your Account"}
            </h2>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 12px;">
                Hello ${name || ""},
            </p>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 20px;">
                ${purpose === "Password Reset"
                ? "We received a request to reset the password for your Thulirva account. Enter the verification code below to proceed:"
                : "Use the following 6-digit verification code to complete your verification with Thulirva:"}
            </p>

            <!-- Prominent OTP Card -->
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #FAF8EF; border: 2px dashed #C2A649; border-radius: 14px; margin: 20px 0;">
                <tr>
                    <td align="center" style="padding: 20px 16px;">
                        <div style="font-size: 11px; font-weight: 700; color: #64748B; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 6px;">
                            ${purpose} Code
                        </div>
                        <div style="font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #123F2B; font-family: 'Courier New', Courier, monospace; margin: 6px 0; padding-left: 10px;">
                            ${formattedOtp}
                        </div>
                        <div style="font-size: 12px; font-weight: 600; color: #D32F2F; margin-top: 6px;">
                            ⏱ Expires in ${expiryMinutes} minutes
                        </div>
                    </td>
                </tr>
            </table>

            <p style="color: #64748B; font-size: 13.5px; line-height: 1.5; margin: 18px 0 0;">
                <strong>Security Notice:</strong> If you did not request this verification code, please ignore this email. Your Thulirva account remains secure and no changes have been made.
            </p>
        `;

        const text = `Hello ${name || ""},\n\nYour Thulirva ${purpose} code is: ${otp}\n\nThis code expires in ${expiryMinutes} minutes.\n\nIf you did not request this code, please safely disregard this email.\n\nThulirva Customer Care`;

        const html = this._wrapTemplate({
            title: `${purpose} Code - Thulirva`,
            preheader: `Your verification code is ${otp}. Valid for ${expiryMinutes} minutes.`,
            bodyHtml
        });

        return this.sendMail({ to, subject, html, text });
    }

    /**
     * Send Enterprise 2-Step Verification (2FA) Email for Admin Access.
     * Sends to all recipients individually — Gmail addresses are mandatory,
     * admin@thulirva.com failures are tolerated (local mailbox may be unavailable).
     */
    async sendAdmin2StepVerificationEmail({
        to = "thulirvaofficial@gmail.com",
        adminName = "System Administrator",
        otp,
        ipAddress = "127.0.0.1",
        userAgent = "Admin Portal",
        expiryMinutes = 10
    }) {
        const formattedOtp = String(otp).split("").join("  ");
        const subject = `🔐 ${otp} is your Thulirva Admin 2-Step Verification Code`;

        const bodyHtml = `
            <div style="background-color: #FEF3C7; border-left: 4px solid #D97706; padding: 12px 16px; border-radius: 6px; margin-bottom: 18px;">
                <strong style="color: #92400E; font-size: 13.5px;">Security Alert: Administrative Login Attempt Detected</strong>
            </div>

            <h2 style="color: #123F2B; font-size: 22px; font-weight: 800; margin: 0 0 14px; text-align: left;">
                Admin Two-Step Verification
            </h2>
            <p style="color: #334155; font-size: 14.5px; line-height: 1.6; margin: 0 0 12px;">
                Hello <strong>${adminName}</strong>,
            </p>
            <p style="color: #334155; font-size: 14.5px; line-height: 1.6; margin: 0 0 20px;">
                An administrative sign-in was requested for the Thulirva Operations &amp; Management Console. Please enter the two-step verification code below to authorize this session:
            </p>

            <!-- Prominent OTP Card -->
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #FAF8EF; border: 2px solid #C2A649; border-radius: 14px; margin: 20px 0;">
                <tr>
                    <td align="center" style="padding: 24px 16px;">
                        <div style="font-size: 11px; font-weight: 800; color: #123F2B; letter-spacing: 2px; text-transform: uppercase; margin-bottom: 6px;">
                            Two-Step Verification Code
                        </div>
                        <div style="font-size: 38px; font-weight: 900; letter-spacing: 12px; color: #123F2B; font-family: 'Courier New', Courier, monospace; margin: 8px 0; padding-left: 12px;">
                            ${formattedOtp}
                        </div>
                        <div style="font-size: 12px; font-weight: 700; color: #DC2626; margin-top: 6px;">
                            ⏱ Code expires in ${expiryMinutes} minutes
                        </div>
                    </td>
                </tr>
            </table>

            <!-- Session Metadata -->
            <div style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 8px; padding: 14px 16px; margin: 20px 0; font-size: 12.5px; color: #475569; line-height: 1.7;">
                <div><strong>Requested From IP:</strong> ${ipAddress}</div>
                <div><strong>Client Platform:</strong> ${userAgent}</div>
                <div><strong>Timestamp:</strong> ${new Date().toUTCString()}</div>
            </div>

            <p style="color: #DC2626; font-size: 13px; line-height: 1.5; margin: 18px 0 0;">
                <strong>Do not share this code with anyone.</strong> Thulirva IT staff will never ask for your verification code. If you did not initiate this login, please investigate and change your master administrative password immediately.
            </p>
        `;

        const text = `Thulirva Admin Two-Step Verification\n\nCode: ${otp}\nExpires in: ${expiryMinutes} minutes\nIP: ${ipAddress}\nTime: ${new Date().toISOString()}\n\nDo not share this code with anyone.`;

        const html = this._wrapTemplate({
            title: `Admin 2-Step Verification - Thulirva`,
            preheader: `Admin verification code: ${otp}. Valid for ${expiryMinutes} minutes.`,
            bodyHtml
        });

        // Build recipient list — always array, deduplicated
        const rawRecipients = Array.isArray(to) ? to : [to];
        const recipients = [...new Set(rawRecipients.filter(r => r && typeof r === "string" && r.includes("@")))];

        // Separate Gmail/external addresses (mandatory) from domain mailbox (best-effort)
        const priorityRecipients = recipients.filter(r => !r.endsWith("@thulirva.com"));
        const domainRecipients = recipients.filter(r => r.endsWith("@thulirva.com"));

        let atLeastOneSent = false;
        const errors = [];

        // 1. Send to all priority recipients (thulirvaofficial@gmail.com, kameshsk6512@gmail.com, etc.)
        if (priorityRecipients.length > 0) {
            try {
                await this.sendMail({ to: priorityRecipients, subject, html, text });
                atLeastOneSent = true;
                console.log(`✓ [2FA EMAIL] Sent to priority recipients: [${priorityRecipients.join(", ")}]`);
            } catch (err) {
                errors.push(`Priority recipients failed: ${err.message}`);
                console.error(`❌ [2FA EMAIL] Failed for priority recipients [${priorityRecipients.join(", ")}]:`, err.message);
            }
        }

        // 2. Best-effort send to domain mailbox (admin@thulirva.com) — failure is non-fatal
        for (const domainAddr of domainRecipients) {
            try {
                await this.sendMail({ to: domainAddr, subject, html, text });
                atLeastOneSent = true;
                console.log(`✓ [2FA EMAIL] Sent to domain mailbox: ${domainAddr}`);
            } catch (err) {
                // Non-fatal: local mailbox may not exist — log but don't throw
                console.warn(`⚠ [2FA EMAIL] Could not deliver to ${domainAddr} (non-fatal): ${err.message}`);
            }
        }

        // If we sent to no one at all, throw so the caller knows
        if (!atLeastOneSent && recipients.length > 0) {
            throw new Error(`2FA email delivery failed for all recipients. Last error: ${errors.join("; ")}`);
        }

        return { success: true, sentTo: recipients };
    }

    /**
     * Send Welcome Registration Email
     */
    async sendWelcomeEmail({ to, name = "Valued Customer", role = "customer" }) {
        const subject = "Welcome to Thulirva! 🌿 Freshness You Can Trust";
        const isPartner = role === "delivery_partner" || role === "partner";

        const bodyHtml = `
            <h2 style="color: #123F2B; font-size: 22px; font-weight: 800; margin: 0 0 14px;">
                Welcome to the Thulirva Family! 🌿
            </h2>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 14px;">
                Hello <strong>${name}</strong>,
            </p>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
                ${isPartner
                ? "Thank you for joining Thulirva as a Delivery Partner. We are thrilled to partner with you to deliver farm-fresh goodness to our community."
                : "Thank you for creating an account with Thulirva. You now have direct access to authentic farm-fresh cow milk, pure country cow ghee, paneer, and natural cold-pressed groceries delivered straight from our pastures."}
            </p>
            
            <div style="background-color: #FAF8EF; border-left: 4px solid #123F2B; padding: 14px 18px; border-radius: 6px; margin: 20px 0;">
                <p style="color: #123F2B; font-size: 14px; font-weight: 700; margin: 0 0 4px;">
                    Account Highlights:
                </p>
                <ul style="color: #475569; font-size: 13.5px; line-height: 1.6; margin: 4px 0 0; padding-left: 18px;">
                    <li>Daily morning milk doorstep delivery before 7:00 AM</li>
                    <li>Flexible subscription management & pause anytime</li>
                    <li>100% natural, laboratory-tested agro & dairy products</li>
                    <li>Direct support via our Helpdesk ticketing system</li>
                </ul>
            </div>

            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 20px 0 0;">
                Warm regards,<br>
                <strong>The Thulirva Team</strong>
            </p>
        `;

        const text = `Welcome to Thulirva, ${name}!\n\nThank you for joining Thulirva. Explore authentic farm-fresh dairy and groceries delivered to your doorstep.\n\nWarm regards,\nThe Thulirva Team`;

        const html = this._wrapTemplate({
            title: "Welcome to Thulirva",
            preheader: `Welcome to Thulirva, ${name}! Freshness you can trust.`,
            bodyHtml
        });

        return this.sendMail({ to, subject, html, text });
    }

    /**
     * Send Support Ticket Creation Confirmation Email
     */
    async sendTicketConfirmationEmail({ to, name = "Customer", ticketNumber, subject: ticketSubject, category, description }) {
        if (!to) return;
        const subject = `[${ticketNumber}] Ticket Received: ${ticketSubject}`;

        const bodyHtml = `
            <div style="display: inline-block; background-color: #E8F0E0; color: #123F2B; font-size: 12px; font-weight: 700; padding: 4px 12px; border-radius: 12px; text-transform: uppercase; margin-bottom: 12px;">
                Support Ticket Created
            </div>
            <h2 style="color: #123F2B; font-size: 21px; font-weight: 800; margin: 0 0 12px;">
                We've Received Your Support Request
            </h2>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 14px;">
                Hello <strong>${name}</strong>,
            </p>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 20px;">
                Your support ticket has been logged in our centralized helpdesk system. A dedicated member of our customer care team is reviewing it.
            </p>

            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #FAF8EF; border: 1px solid #EADBBE; border-radius: 12px; margin: 16px 0;">
                <tr>
                    <td style="padding: 16px 20px;">
                        <p style="margin: 0 0 8px; font-size: 13px; color: #64748B;">
                            <strong>Ticket Reference:</strong> <span style="color: #123F2B; font-weight: 700;">${ticketNumber}</span>
                        </p>
                        <p style="margin: 0 0 8px; font-size: 13px; color: #64748B;">
                            <strong>Category:</strong> ${category || "General Support"}
                        </p>
                        <p style="margin: 0 0 8px; font-size: 13px; color: #64748B;">
                            <strong>Subject:</strong> ${ticketSubject}
                        </p>
                        <p style="margin: 0; font-size: 13px; color: #64748B;">
                            <strong>Message:</strong> ${description ? description.slice(0, 200) : "No description provided"}
                        </p>
                    </td>
                </tr>
            </table>

            <p style="color: #475569; font-size: 13.5px; line-height: 1.5; margin: 18px 0 0;">
                You can track updates or reply directly via the Thulirva App or website helpdesk.
            </p>
        `;

        const text = `Hello ${name},\n\nYour support ticket ${ticketNumber} has been received.\n\nSubject: ${ticketSubject}\nCategory: ${category}\n\nOur team is reviewing your request.\n\nThulirva Customer Care`;

        const html = this._wrapTemplate({
            title: `Support Ticket ${ticketNumber}`,
            preheader: `Ticket ${ticketNumber} received: ${ticketSubject}`,
            bodyHtml
        });

        return this.sendMail({ to, subject, html, text });
    }

    /**
     * Send Support Ticket Update / Reply Email
     */
    async sendTicketUpdateEmail({ to, name = "Customer", ticketNumber, subject: ticketSubject, updateType = "reply", message = "", senderName = "Support Agent", status = null }) {
        if (!to) return;
        const subject = `[Update: ${ticketNumber}] ${ticketSubject}`;

        const isResolved = status && (status.toUpperCase() === "RESOLVED" || status.toUpperCase() === "CLOSED");

        const bodyHtml = `
            <div style="display: inline-block; background-color: ${isResolved ? '#DCFCE7' : '#E0F2FE'}; color: ${isResolved ? '#15803D' : '#0369A1'}; font-size: 12px; font-weight: 700; padding: 4px 12px; border-radius: 12px; text-transform: uppercase; margin-bottom: 12px;">
                ${isResolved ? 'Ticket Resolved' : 'New Response on Ticket'}
            </div>
            <h2 style="color: #123F2B; font-size: 21px; font-weight: 800; margin: 0 0 12px;">
                ${isResolved ? 'Your Ticket Has Been Resolved' : 'New Update on Your Support Ticket'}
            </h2>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 14px;">
                Hello <strong>${name}</strong>,
            </p>
            <p style="color: #334155; font-size: 15px; line-height: 1.6; margin: 0 0 16px;">
                ${isResolved
                ? `Your support ticket <strong>${ticketNumber}</strong> has been marked as resolved.`
                : `<strong>${senderName}</strong> has posted a response to your ticket <strong>${ticketNumber}</strong>:`}
            </p>

            ${message ? `
            <div style="background-color: #FAF8EF; border-left: 4px solid #123F2B; padding: 14px 18px; border-radius: 6px; margin: 16px 0; font-size: 14px; color: #334155; line-height: 1.6;">
                "${message}"
            </div>` : ""}

            <p style="color: #475569; font-size: 13.5px; line-height: 1.5; margin: 18px 0 0;">
                If your issue is not fully addressed, you may reopen or reply to this ticket directly through your Thulirva mobile app or account dashboard.
            </p>
        `;

        const text = `Hello ${name},\n\nUpdate on ticket ${ticketNumber}: ${ticketSubject}\n\nMessage: ${message}\n\nThulirva Customer Care`;

        const html = this._wrapTemplate({
            title: `Update on Ticket ${ticketNumber}`,
            preheader: `Update on your ticket ${ticketNumber}`,
            bodyHtml
        });

        return this.sendMail({ to, subject, html, text });
    }

    /**
     * Send Service-Branded Transactional Order Lifecycle Email (15 events)
     */
    async sendOrderLifecycleEmail({ eventType, order, serviceType = "daily_essentials", extra = {} }) {
        const to = order?.customer_email || order?.email;
        if (!to) return { skipped: true, reason: "No recipient email" };

        const svc = order?.service_type || serviceType || "daily_essentials";
        const isMeat = svc === "meat_seafood";
        const brandLabel = isMeat ? "Kari & Catch" : "THULIRVA";
        const brandTagline = isMeat ? "QUALITY IN EVERY CUT" : "ROOTED IN NATURE";
        const orderRef = order?.order_number || `#${order?.id || ""}`;
        const custName = order?.customer_name || "Valued Customer";
        const total = Number(order?.total || 0).toFixed(2);
        const scheduleHtml = isMeat && order?.scheduled_delivery_date
            ? `<p style="margin:6px 0;font-size:13px;color:#334155;"><strong>Scheduled Delivery:</strong> ${order.scheduled_delivery_date} (${order.scheduled_slot_label || "Selected Slot"})</p>`
            : "";
        const waiverHtml = order?.delivery_waiver_reason
            ? `<p style="margin:6px 0;font-size:12.5px;color:#166534;"><strong>Benefit Applied:</strong> ${order.delivery_waiver_reason}</p>`
            : "";

        const eventConfigs = {
            order_placed: {
                badge: isMeat ? "Pre-Order Placed" : "Order Placed",
                heading: `${isMeat ? "Pre-Order" : "Order"} ${orderRef} Received`,
                intro: `Thank you for ordering with ${isMeat ? "Kari & Catch" : "THULIRVA Daily Essentials"}. We have received your order.`,
                subject: `[${orderRef}] ${isMeat ? "Pre-Order" : "Order"} Placed — ${brandLabel}`
            },
            payment_pending: {
                badge: "Payment Verification Pending",
                heading: `Payment Under Review for ${orderRef}`,
                intro: `We have received your payment details (Ref: ${order?.transaction_id || "Pending"}). Our team is verifying it shortly.`,
                subject: `[${orderRef}] Payment Verification Pending — ${brandLabel}`
            },
            payment_verified: {
                badge: "Payment Verified",
                heading: `Payment Confirmed for ${orderRef}`,
                intro: `Your payment of ₹${total} has been verified and confirmed.`,
                subject: `[${orderRef}] Payment Confirmed — ${brandLabel}`
            },
            payment_failed: {
                badge: "Payment Issue",
                heading: `Payment Verification Failed for ${orderRef}`,
                intro: `We could not verify your payment${extra.reason ? `: ${extra.reason}` : "."} Please contact support or retry payment.`,
                subject: `[${orderRef}] Action Required: Payment Verification — ${brandLabel}`
            },
            preorder_confirmed: {
                badge: "Pre-Order Confirmed",
                heading: `Pre-Order ${orderRef} Confirmed`,
                intro: `Your Kari & Catch pre-order is confirmed and scheduled for fresh preparation.`,
                subject: `[${orderRef}] Kari & Catch Pre-Order Confirmed`
            },
            order_preparing: {
                badge: isMeat ? "Cleaning & Cutting" : "Preparing Order",
                heading: `${isMeat ? "Fresh Cleaning & Cutting Started" : "Order Being Prepared"} (${orderRef})`,
                intro: isMeat
                    ? "Our Kari & Catch team is freshly cutting and cleaning your items to your exact preferences."
                    : "Your Daily Essentials order is being packed fresh at our hub.",
                subject: `[${orderRef}] ${isMeat ? "Cleaning & Cutting in Progress" : "Preparing Your Order"} — ${brandLabel}`
            },
            packed_ready: {
                badge: "Packed & Ready",
                heading: `Order ${orderRef} is Packed & Ready`,
                intro: `Your ${brandLabel} order has passed quality check, is sealed hygienically, and is ready for dispatch.`,
                subject: `[${orderRef}] Packed & Ready for Dispatch — ${brandLabel}`
            },
            out_for_delivery: {
                badge: "Out for Delivery",
                heading: `Order ${orderRef} is On the Way!`,
                intro: `${order?.partner_name ? `Our delivery partner ${order.partner_name} is` : "Our delivery partner is"} on the way to your doorstep.`,
                subject: `[${orderRef}] Out for Delivery — ${brandLabel}`
            },
            delivered: {
                badge: "Delivered",
                heading: `Order ${orderRef} Delivered`,
                intro: `Your order has been delivered! Thank you for choosing ${brandLabel}.`,
                subject: `[${orderRef}] Delivered Successfully — ${brandLabel}`
            },
            order_cancelled: {
                badge: "Order Cancelled",
                heading: `Order ${orderRef} Cancelled`,
                intro: `Your order has been cancelled${extra.reason ? `: ${extra.reason}` : "."}`,
                subject: `[${orderRef}] Order Cancelled — ${brandLabel}`
            },
            refund_initiated: {
                badge: "Refund Initiated",
                heading: `Refund Initiated for ${orderRef}`,
                intro: `A refund of ₹${Number(extra.refund_amount || order?.refund_amount || total).toFixed(2)} has been initiated${extra.reason ? ` (${extra.reason})` : ""}.`,
                subject: `[${orderRef}] Refund Initiated — ${brandLabel}`
            },
            refund_completed: {
                badge: "Refund Completed",
                heading: `Refund Completed for ${orderRef}`,
                intro: `Your refund of ₹${Number(extra.refund_amount || order?.refund_amount || total).toFixed(2)} has been processed.`,
                subject: `[${orderRef}] Refund Completed — ${brandLabel}`
            },
            subscription_activated: {
                badge: "Subscription Active",
                heading: `Daily Essentials Subscription Activated`,
                intro: "Your recurring subscription is now active and scheduled for doorstep delivery.",
                subject: `Subscription Activated — THULIRVA Daily Essentials`
            },
            delivery_partner_assigned: {
                badge: "Partner Assigned",
                heading: `Delivery Partner Assigned for ${orderRef}`,
                intro: `${order?.partner_name || "A delivery partner"} has been assigned to deliver your ${brandLabel} order.`,
                subject: `[${orderRef}] Delivery Partner Assigned — ${brandLabel}`
            },
            delivery_failed_rescheduled: {
                badge: "Delivery Rescheduled",
                heading: `Delivery Attempt Update for ${orderRef}`,
                intro: `We could not complete delivery${extra.reason ? ` (${extra.reason})` : ""}. Our team will reschedule your delivery promptly.`,
                subject: `[${orderRef}] Delivery Rescheduled — ${isMeat ? "Kari & Catch" : "THULIRVA"}`
            }
        };

        const cfg = eventConfigs[eventType] || eventConfigs.order_placed;
        const bodyHtml = `
            <div style="display:inline-block;background-color:#E8F0E0;color:#123F2B;font-size:12px;font-weight:700;padding:4px 12px;border-radius:12px;text-transform:uppercase;margin-bottom:12px;">
                ${cfg.badge}
            </div>
            <h2 style="color:#123F2B;font-size:21px;font-weight:800;margin:0 0 12px;">${cfg.heading}</h2>
            <p style="color:#334155;font-size:15px;line-height:1.6;margin:0 0 12px;">Hello <strong>${custName}</strong>,</p>
            <p style="color:#334155;font-size:15px;line-height:1.6;margin:0 0 16px;">${cfg.intro}</p>
            <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#FAF8EF;border:1px solid #EADBBE;border-radius:12px;margin:16px 0;">
                <tr><td style="padding:16px 20px;">
                    <p style="margin:0 0 6px;font-size:13px;color:#334155;"><strong>Order Reference:</strong> ${orderRef}</p>
                    <p style="margin:0 0 6px;font-size:13px;color:#334155;"><strong>Service:</strong> ${brandLabel} &mdash; ${brandTagline}</p>
                    <p style="margin:0 0 6px;font-size:13px;color:#334155;"><strong>Order Total:</strong> ₹${total}</p>
                    ${scheduleHtml}
                    ${waiverHtml}
                </td></tr>
            </table>
        `;

        const html = this._wrapTemplate({
            title: cfg.subject,
            preheader: cfg.intro,
            bodyHtml,
            serviceType: svc
        });

        try {
            const res = await this.sendMail({ to, subject: cfg.subject, html, text: `${cfg.heading}\n\n${cfg.intro}\nOrder: ${orderRef}\nTotal: ₹${total}` });
            const { pool } = require("../config/database");
            await pool.query(
                `INSERT INTO email_dispatch_logs (order_id, event_type, service_type, recipient, subject, status)
                 VALUES ($1,$2,$3,$4,$5,'sent')`,
                [String(order?.id || orderRef), eventType, svc, to, cfg.subject]
            ).catch(() => {});
            return res;
        } catch (err) {
            try {
                const { pool } = require("../config/database");
                await pool.query(
                    `INSERT INTO email_dispatch_logs (order_id, event_type, service_type, recipient, subject, status, error_message)
                     VALUES ($1,$2,$3,$4,$5,'failed',$6)`,
                    [String(order?.id || orderRef), eventType, svc, to, cfg.subject, err.message]
                ).catch(() => {});
            } catch (_) {}
            return { success: false, error: err.message };
        }
    }
}

// Export singleton instance
module.exports = new EmailService();

