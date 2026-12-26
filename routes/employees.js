const express = require("express");
const { authenticateToken, superAdminOnly } = require("../middleware/auth");
const { logEmployeeAudit } = require("../middleware/rbac");
const empSvc = require("../services/employeeService");

const router = express.Router();
const authRouter = express.Router();

// Employee login & forced first-login password change (mounted at /api/admin/auth)
authRouter.post("/employee-login", async (req, res) => {
    try {
        const { login_id, employee_code, password } = req.body || {};
        const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || null;
        const ua = req.headers["user-agent"] || null;
        const result = await empSvc.loginEmployee(login_id || employee_code, password, ip, ua);
        if (!result.success) {
            return res.status(result.status || 401).json({ success: false, message: result.message });
        }
        return res.json(result);
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

authRouter.post("/change-password", authenticateToken, async (req, res) => {
    try {
        if (!req.user?.is_employee) {
            return res.status(400).json({ success: false, message: "Use admin security settings to change Super Admin password." });
        }
        const { current_password, new_password } = req.body || {};
        const updated = await empSvc.changeEmployeePassword(req.user.employee_id || req.user.id, current_password, new_password);
        await logEmployeeAudit({ req, module: "employees", action: "password_changed", targetId: updated.employee_code });
        return res.json({ success: true, message: "Password updated. Please sign in again.", employee: updated });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

// Super Admin employee & RBAC routes (mounted at /api/admin/employees)
router.use(authenticateToken, superAdminOnly);

router.get("/", async (req, res) => {
    try {
        const employees = await empSvc.listEmployees();
        return res.json({ success: true, employees });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/roles", async (req, res) => {
    try {
        const roles = await empSvc.listRoles();
        return res.json({ success: true, roles });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/roles", async (req, res) => {
    try {
        const role = await empSvc.upsertRole(req.body || {});
        await logEmployeeAudit({ req, module: "rbac", action: "role_created", targetId: role.role_key, afterState: role });
        return res.status(201).json({ success: true, role });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.put("/roles/:id", async (req, res) => {
    try {
        const role = await empSvc.upsertRole(req.body || {}, Number(req.params.id));
        await logEmployeeAudit({ req, module: "rbac", action: "role_updated", targetId: role.role_key, afterState: role });
        return res.json({ success: true, role });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/", async (req, res) => {
    try {
        const result = await empSvc.createEmployee(req.body || {}, req.user?.name || req.user?.email || "Super Admin");
        await logEmployeeAudit({
            req,
            module: "employees",
            action: "employee_created",
            serviceType: result.employee.service_access,
            targetId: result.employee.employee_code,
            afterState: result.employee
        });
        return res.status(201).json({ success: true, ...result });
    } catch (err) {
        const code = err.code === "23505" ? 409 : 400;
        const msg = err.code === "23505" ? "Employee code or login ID already exists." : err.message;
        return res.status(code).json({ success: false, message: msg });
    }
});

router.put("/:id", async (req, res) => {
    try {
        const { before, after } = await empSvc.updateEmployee(Number(req.params.id), req.body || {});
        await logEmployeeAudit({
            req,
            module: "employees",
            action: "employee_updated",
            serviceType: after.service_access,
            targetId: after.employee_code,
            beforeState: before,
            afterState: after
        });
        return res.json({ success: true, employee: after });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/:id/reset-password", async (req, res) => {
    try {
        const result = await empSvc.resetEmployeePassword(Number(req.params.id), req.body?.temporary_password || null);
        await logEmployeeAudit({
            req,
            module: "employees",
            action: "password_reset",
            targetId: result.employee.employee_code
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/:id/revoke-sessions", async (req, res) => {
    try {
        const employee = await empSvc.revokeEmployeeSessions(Number(req.params.id));
        await logEmployeeAudit({
            req,
            module: "employees",
            action: "sessions_revoked",
            targetId: employee.employee_code
        });
        return res.json({ success: true, employee, message: "All active sessions revoked." });
    } catch (err) {
        return res.status(400).json({ success: false, message: err.message });
    }
});

router.get("/audit-logs", async (req, res) => {
    try {
        const logs = await empSvc.getAuditLogs(req.query.limit || 100);
        return res.json({ success: true, logs });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/login-history", async (req, res) => {
    try {
        const history = await empSvc.getLoginHistory(req.query.limit || 100);
        return res.json({ success: true, history });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = {
    employeeAdminRouter: router,
    employeeAuthRouter: authRouter
};

