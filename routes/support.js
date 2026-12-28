const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { authenticateToken, adminOnly } = require("../middleware/auth");
const {
    createTicket,
    addTicketMessage,
    addInternalNote,
    getUserTickets,
    getTicketDetails,
    getAdminTickets,
    updateTicketStatus,
    updateTicketPriority,
    assignTicketAgent,
    reopenTicket
} = require("../services/supportService");

const router = express.Router();

// Multer storage for support screenshots/attachments
const uploadDir = path.resolve(__dirname, "..", "public", "uploads", "support");
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const ALLOWED_SUPPORT_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".pdf"]);
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const rawExt = path.extname(file.originalname || "").toLowerCase();
        const safeExt = ALLOWED_SUPPORT_EXTS.has(rawExt) ? rawExt : ".jpg";
        cb(null, `support_${Date.now()}_${Math.floor(Math.random() * 1000)}${safeExt}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
    fileFilter: (req, file, cb) => {
        const rawExt = path.extname(file.originalname || "").toLowerCase();
        const allowedMime = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"]);
        if (allowedMime.has(file.mimetype) && (!rawExt || ALLOWED_SUPPORT_EXTS.has(rawExt))) {
            cb(null, true);
        } else {
            cb(new Error("Only JPG, PNG, WebP images and PDF documents are allowed."));
        }
    }
});

/* =========================================================================
   1. CUSTOMER & DELIVERY PARTNER SUPPORT ENDPOINTS
   Base mount: /api/support
========================================================================= */

/**
 * POST /api/support/tickets
 * Create a new support ticket
 */
router.post("/tickets", authenticateToken, upload.single("attachment"), async (req, res) => {
    try {
        const { category, issue_category, subject, description, order_id, orderId, service_type, serviceType } = req.body;
        const finalCategory = category || issue_category;
        if (!finalCategory || !subject || !description) {
            return res.status(400).json({
                success: false,
                message: "Category, subject, and description are required to raise a ticket."
            });
        }

        const { normalizeServiceType } = require("../utils/serviceIsolation");
        const resolvedSvc = normalizeServiceType(service_type || serviceType, "daily_essentials", false);
        const userId = req.user.partner_id || req.user.id;
        const userName = req.user.name || (resolvedSvc === "meat_seafood" ? "Kari & Catch User" : "Thulirva User");
        const userPhone = req.user.phone || "";
        const userEmail = req.user.email || "";
        const userType = req.user.role === "delivery_partner" ? "delivery_partner" : "customer";
        const isAdmin = req.user.role === "admin" || req.user.role === "super_admin";

        const attachmentUrl = req.file ? `/uploads/support/${req.file.filename}` : null;

        const ticket = await createTicket({
            userId,
            userName,
            userPhone,
            userEmail,
            userType,
            category: finalCategory,
            subject,
            description,
            orderId: order_id || orderId || null,
            serviceType: resolvedSvc,
            priority: isAdmin ? (req.body.priority || "NORMAL") : "NORMAL",
            attachmentUrl
        });

        return res.status(201).json({
            success: true,
            message: "Support ticket created successfully.",
            ticket
        });
    } catch (err) {
        console.error("[SUPPORT CREATE ERROR]:", err);
        return res.status(500).json({
            success: false,
            message: "Failed to create support ticket: " + (err.message || "Unknown error")
        });
    }
});

/**
 * GET /api/support/tickets
 * List all tickets for the authenticated customer or partner
 */
router.get("/tickets", authenticateToken, async (req, res) => {
    try {
        const userId = req.user.partner_id || req.user.id;
        const userType = req.user.role === "delivery_partner" ? "delivery_partner" : "customer";
        const rawSvc = req.query.service_type || req.query.serviceType;
        const { normalizeServiceType } = require("../utils/serviceIsolation");
        const filterSvc = rawSvc && String(rawSvc).toLowerCase() !== "all"
            ? normalizeServiceType(rawSvc, null, true)
            : null;

        let tickets = await getUserTickets(userId, userType);
        if (filterSvc) {
            tickets = tickets.filter(t => {
                const tSvc = normalizeServiceType(t.service_type, "daily_essentials", false);
                return tSvc === filterSvc;
            });
        }
        return res.json({
            success: true,
            service_type: filterSvc || "all",
            count: tickets.length,
            tickets
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: "Failed to fetch support tickets: " + err.message
        });
    }
});

/**
 * GET /api/support/tickets/:ticketId
 * View ticket details and conversation thread
 */
router.get("/tickets/:ticketId", authenticateToken, async (req, res) => {
    try {
        const { ticketId } = req.params;
        const userId = req.user.partner_id || req.user.id;
        const isAdmin = req.user.role === "admin" || req.user.role === "super_admin";

        const details = await getTicketDetails(ticketId, isAdmin);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }

        // Strict authorization: Non-admins can only view their own tickets (matching both user_id and user_type)
        const callerType = req.user.role === "delivery_partner" ? "delivery_partner" : "customer";
        const ticketType = String(details.ticket.user_type || "customer").toLowerCase();
        if (!isAdmin && (String(details.ticket.user_id) !== String(userId) || ticketType !== callerType)) {
            return res.status(403).json({
                success: false,
                message: "Access Denied: You do not have permission to view this ticket."
            });
        }

        return res.json({
            success: true,
            ...details
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: "Failed to fetch ticket details: " + err.message
        });
    }
});

/**
 * POST /api/support/tickets/:ticketId/messages
 * User reply to a support ticket
 */
router.post("/tickets/:ticketId/messages", authenticateToken, upload.single("attachment"), async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { message } = req.body;
        const attachmentUrl = req.file ? `/uploads/support/${req.file.filename}` : null;

        if (!message && !attachmentUrl) {
            return res.status(400).json({ success: false, message: "Message or attachment is required." });
        }

        const userId = req.user.partner_id || req.user.id;
        const userName = req.user.name || "User";
        const userRole = req.user.role === "delivery_partner" ? "delivery_partner" : "customer";

        // Verify ticket access
        const details = await getTicketDetails(ticketId, false);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }
        if (String(details.ticket.user_id) !== String(userId)) {
            return res.status(403).json({ success: false, message: "Unauthorized access to this ticket." });
        }

        const msg = await addTicketMessage({
            ticketId: details.ticket.ticket_number,
            senderId: userId,
            senderName: userName,
            senderRole: userRole,
            message: message || "Attachment uploaded.",
            attachmentUrl
        });

        return res.status(201).json({
            success: true,
            message: "Reply sent successfully.",
            data: msg
        });
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: "Failed to send reply: " + err.message
        });
    }
});

/**
 * POST /api/support/tickets/:ticketId/reopen
 * Reopen a resolved or closed ticket
 */
router.post("/tickets/:ticketId/reopen", authenticateToken, async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { reason } = req.body;
        const userId = req.user.partner_id || req.user.id;
        const userRole = req.user.role === "delivery_partner" ? "delivery_partner" : "customer";

        const details = await getTicketDetails(ticketId, false);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }
        if (String(details.ticket.user_id) !== String(userId) && req.user.role !== "admin" && req.user.role !== "super_admin") {
            return res.status(403).json({ success: false, message: "Unauthorized access to this ticket." });
        }

        const result = await reopenTicket({
            ticketId,
            userId,
            userRole,
            reason: reason || "Customer/Partner requested ticket reopening."
        });

        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Failed to reopen ticket: " + err.message });
    }
});

/* =========================================================================
   2. ADMIN SUPPORT ENDPOINTS
   Base mount: /api/admin/support
========================================================================= */

const adminRouter = express.Router();
adminRouter.use(authenticateToken, adminOnly);

/**
 * GET /api/admin/support/tickets
 * Admin ticket roster with metrics, filtering & pagination
 */
adminRouter.get("/tickets", async (req, res) => {
    try {
        const { status, priority, category, user_type, search, page, limit } = req.query;
        const data = await getAdminTickets({
            status,
            priority,
            category,
            userType: user_type,
            search,
            page: parseInt(page, 10) || 1,
            limit: parseInt(limit, 10) || 20
        });
        return res.json({ success: true, ...data });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Error fetching admin tickets: " + err.message });
    }
});

/**
 * GET /api/admin/support/tickets/:ticketId
 * Full ticket view including internal notes
 */
adminRouter.get("/tickets/:ticketId", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const details = await getTicketDetails(ticketId, true);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }
        return res.json({ success: true, ...details });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Error fetching ticket: " + err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/reply
 * Admin replies to customer/partner
 */
adminRouter.post("/tickets/:ticketId/reply", upload.single("attachment"), async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { message } = req.body;
        const attachmentUrl = req.file ? `/uploads/support/${req.file.filename}` : null;

        if (!message && !attachmentUrl) {
            return res.status(400).json({ success: false, message: "Message or attachment is required." });
        }

        const details = await getTicketDetails(ticketId, true);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }

        const adminName = req.user.name || "Customer Support Specialist";
        const msg = await addTicketMessage({
            ticketId: details.ticket.ticket_number,
            senderId: req.user.id || 1,
            senderName: adminName,
            senderRole: "admin",
            message: message || "Attachment provided.",
            attachmentUrl
        });

        return res.status(201).json({
            success: true,
            message: "Support reply sent successfully.",
            data: msg
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Failed to send support reply: " + err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/escalate
 * Escalate a support ticket with reason & emit pending-actions update
 */
adminRouter.post("/tickets/:ticketId/escalate", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { reason } = req.body || {};
        const adminName = req.user.name || req.user.email || "Admin";
        const { emitPendingActionsUpdate } = require("../utils/priceProtection");
        const { pool } = require("../config/database");
        try {
            await pool.query(
                `UPDATE support_tickets
                 SET status = 'ESCALATED', priority = 'URGENT', escalated_at = NOW(),
                     escalated_by = $1, escalation_reason = $2, updated_at = NOW()
                 WHERE ticket_number = $3 OR id::text = $3`,
                [adminName, reason ? String(reason).slice(0, 500) : "Escalated by admin", String(ticketId)]
            );
        } catch (_) {}
        const result = await updateTicketStatus(ticketId, "ESCALATED", req.user.id, adminName);
        await updateTicketPriority(ticketId, "URGENT", req.user.id, adminName).catch(() => {});
        emitPendingActionsUpdate({ domain: "support", action: "escalated", ticket_id: ticketId });
        return res.json({ success: true, message: "Ticket escalated to urgent attention.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * PATCH /api/admin/support/tickets/:ticketId/status
 * Update ticket lifecycle status
 */
adminRouter.patch("/tickets/:ticketId/status", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { status, resolution_summary } = req.body;
        if (!status) {
            return res.status(400).json({ success: false, message: "Status is required." });
        }
        const { emitPendingActionsUpdate } = require("../utils/priceProtection");
        const { pool } = require("../config/database");
        if (resolution_summary && ["RESOLVED", "CLOSED"].includes(String(status).toUpperCase())) {
            await pool.query(
                "UPDATE support_tickets SET resolution_summary = $1 WHERE ticket_number = $2 OR id::text = $2",
                [String(resolution_summary).slice(0, 1000), String(ticketId)]
            ).catch(() => {});
        }

        const adminName = req.user.name || "Super Admin";
        const result = await updateTicketStatus(ticketId, status, req.user.id, adminName);
        emitPendingActionsUpdate({ domain: "support", action: "status_changed", ticket_id: ticketId });
        return res.json({ success: true, message: "Ticket status updated.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});
adminRouter.put("/tickets/:ticketId/status", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { status } = req.body;
        if (!status) {
            return res.status(400).json({ success: false, message: "Status is required." });
        }

        const adminName = req.user.name || "Super Admin";
        const result = await updateTicketStatus(ticketId, status, req.user.id, adminName);
        return res.json({ success: true, message: "Ticket status updated.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * PATCH & PUT /api/admin/support/tickets/:ticketId/priority
 * Update ticket priority
 */
adminRouter.patch("/tickets/:ticketId/priority", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { priority } = req.body;
        if (!priority) {
            return res.status(400).json({ success: false, message: "Priority is required." });
        }

        const adminName = req.user.name || "Super Admin";
        const result = await updateTicketPriority(ticketId, priority, req.user.id, adminName);
        return res.json({ success: true, message: "Ticket priority updated.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});
adminRouter.put("/tickets/:ticketId/priority", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { priority } = req.body;
        if (!priority) {
            return res.status(400).json({ success: false, message: "Priority is required." });
        }

        const adminName = req.user.name || "Super Admin";
        const result = await updateTicketPriority(ticketId, priority, req.user.id, adminName);
        return res.json({ success: true, message: "Ticket priority updated.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * PATCH & POST /api/admin/support/tickets/:ticketId/assign
 * Assign agent to ticket
 */
adminRouter.patch("/tickets/:ticketId/assign", async (req, res) => {
    try {
        const { ticketId } = req.params;
        let { admin_id, admin_name, assigned_agent } = req.body;
        if (!admin_name && assigned_agent) {
            admin_name = assigned_agent;
        }
        if (!admin_name) {
            return res.status(400).json({ success: false, message: "admin_name or assigned_agent is required." });
        }
        admin_id = admin_id || req.user.id || 1;

        const result = await assignTicketAgent(ticketId, admin_id, admin_name);
        return res.json({ success: true, message: "Support agent assigned.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});
adminRouter.post("/tickets/:ticketId/assign", async (req, res) => {
    try {
        const { ticketId } = req.params;
        let { admin_id, admin_name, assigned_agent } = req.body;
        if (!admin_name && assigned_agent) {
            admin_name = assigned_agent;
        }
        if (!admin_name) {
            return res.status(400).json({ success: false, message: "admin_name or assigned_agent is required." });
        }
        admin_id = admin_id || req.user.id || 1;

        const result = await assignTicketAgent(ticketId, admin_id, admin_name);
        return res.json({ success: true, message: "Support agent assigned.", ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/reopen
 * Admin reopens a ticket
 */
adminRouter.post("/tickets/:ticketId/reopen", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { reason } = req.body;
        const result = await reopenTicket({
            ticketId,
            userId: req.user.id,
            userRole: "admin",
            reason: reason || "Admin reopened ticket for further investigation."
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/internal-notes
 * Add private internal note (never shown to customer/partner)
 */
adminRouter.post("/tickets/:ticketId/internal-notes", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { note } = req.body;
        if (!note || !note.trim()) {
            return res.status(400).json({ success: false, message: "Note text is required." });
        }

        const adminName = req.user.name || "Support Admin";
        const internalNote = await addInternalNote({
            ticketId,
            adminId: req.user.id || 1,
            adminName,
            note: note.trim()
        });

        return res.status(201).json({
            success: true,
            message: "Internal note recorded.",
            note: internalNote
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Failed to record internal note: " + err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/approve-profile-update
 * Admin approves partner profile update request and automatically updates delivery_partners.json
 */
adminRouter.post("/tickets/:ticketId/approve-profile-update", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const details = await getTicketDetails(ticketId, true);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }
        const ticket = details.ticket;
        const partnerId = ticket.user_id;

        let { field, requested_value } = req.body;
        if (!field && ticket.metadata && ticket.metadata.field) {
            field = ticket.metadata.field;
            requested_value = ticket.metadata.requested_value;
        }

        const partnersFile = path.resolve(__dirname, "..", "data", "delivery_partners.json");
        let partners = [];
        if (fs.existsSync(partnersFile)) {
            partners = JSON.parse(fs.readFileSync(partnersFile, "utf-8"));
        }
        const partnerIdx = partners.findIndex(p => p.partner_id === partnerId);
        if (partnerIdx === -1) {
            return res.status(404).json({ success: false, message: `Partner ${partnerId} not found in database.` });
        }

        const allowedFields = ["name", "phone", "email", "vehicle_type", "vehicle_number", "address", "assigned_area", "city", "pincode"];
        if (field && allowedFields.includes(field)) {
            partners[partnerIdx][field] = requested_value;
            partners[partnerIdx].updated_at = new Date().toISOString();
            fs.writeFileSync(partnersFile, JSON.stringify(partners, null, 2), "utf-8");
        }

        const adminName = req.user.name || "Super Admin";
        await updateTicketStatus(ticketId, "RESOLVED", req.user.id, adminName);

        await addTicketMessage({
            ticketId: ticket.ticket_number,
            senderId: req.user.id || 1,
            senderName: adminName,
            senderRole: "admin",
            message: `Profile update request for '${field || "profile details"}' has been approved and applied to your profile.`
        });

        try {
            const { sendNotification } = require("../services/notificationService");
            const { emitToPartner } = require("../services/socketService");
            await sendNotification({
                recipientId: partnerId,
                recipientRole: "delivery_partner",
                title: "Profile Update Approved",
                message: `Your request to update ${field || "profile details"} has been approved and updated.`,
                type: "PROFILE_UPDATED"
            });
            emitToPartner(partnerId, "profile:updated", { partner: partners[partnerIdx] });
        } catch (_) {}

        return res.json({
            success: true,
            message: "Profile update approved and applied successfully.",
            updated_partner: partners[partnerIdx]
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * POST /api/admin/support/tickets/:ticketId/reject-profile-update
 * Admin rejects partner profile update request
 */
adminRouter.post("/tickets/:ticketId/reject-profile-update", async (req, res) => {
    try {
        const { ticketId } = req.params;
        const { rejection_reason } = req.body;
        const details = await getTicketDetails(ticketId, true);
        if (!details || !details.ticket) {
            return res.status(404).json({ success: false, message: "Ticket not found." });
        }
        const ticket = details.ticket;
        const partnerId = ticket.user_id;

        const adminName = req.user.name || "Super Admin";
        await updateTicketStatus(ticketId, "CLOSED", req.user.id, adminName);

        const reasonText = rejection_reason || "Details could not be verified with supporting documentation.";
        await addTicketMessage({
            ticketId: ticket.ticket_number,
            senderId: req.user.id || 1,
            senderName: adminName,
            senderRole: "admin",
            message: `Profile update request was rejected. Reason: ${reasonText}`
        });

        try {
            const { sendNotification } = require("../services/notificationService");
            await sendNotification({
                recipientId: partnerId,
                recipientRole: "delivery_partner",
                title: "Profile Update Rejected",
                message: `Your request to update profile details was rejected. Reason: ${reasonText}`,
                type: "PROFILE_REJECTED"
            });
        } catch (_) {}

        return res.json({
            success: true,
            message: "Profile update request rejected."
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = {
    supportRouter: router,
    adminSupportRouter: adminRouter
};

