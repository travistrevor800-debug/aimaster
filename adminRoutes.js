import { neon } from "@neondatabase/serverless";

const db = () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  return neon(process.env.DATABASE_URL);
};

export function mountAdminRoutes(app, neonSession, isOwner) {
  async function owner(req, res) {
    const session = await neonSession(req);
    if (!session) { res.status(401).json({ message: "Please sign in first." }); return null; }
    if (!isOwner(session)) { res.status(403).json({ message: "Administrator access required." }); return null; }
    return session;
  }

  app.get("/api/admin/users", async (req, res) => {
    try {
      if (!await owner(req, res)) return;
      const users = await db().query('SELECT u.id,u.name,u.email,u."emailVerified" AS email_verified,u."createdAt" AS created_at,u."updatedAt" AS updated_at,COALESCE(u.banned,false) AS banned,u."banReason" AS ban_reason,COUNT(e.id)::int AS total_events,MAX(e.created_at) AS last_active FROM neon_auth."user" u LEFT JOIN public.usage_events e ON e.user_id=u.id GROUP BY u.id ORDER BY u."createdAt" DESC LIMIT 500');
      res.set("Cache-Control", "no-store"); res.json({ users });
    } catch (error) { console.error("[Admin users]", error?.message); res.status(503).json({ message: "Could not load user accounts." }); }
  });

  app.patch("/api/admin/users/:id/status", async (req, res) => {
    try {
      const admin = await owner(req, res); if (!admin) return;
      const id = String(req.params.id || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ message: "Invalid user ID." });
      if (id === admin.user.id) return res.status(400).json({ message: "You cannot suspend your own administrator account." });
      const banned = req.body?.banned === true;
      const reason = banned ? String(req.body?.reason || "Suspended by administrator").slice(0, 500) : null;
      const sql = db();
      const rows = await sql.query('UPDATE neon_auth."user" SET banned=$2,"banReason"=$3,"banExpires"=NULL,"updatedAt"=NOW() WHERE id=$1 RETURNING id,email,banned', [id,banned,reason]);
      if (!rows.length) return res.status(404).json({ message: "User not found." });
      await sql.query("INSERT INTO public.admin_audit_events (admin_email,action,target_user_id,details) VALUES ($1,$2,$3,$4::jsonb)", [admin.user.email,banned ? "user_suspended" : "user_reactivated",id,JSON.stringify({ reason })]);
      res.json({ success: true, user: rows[0] });
    } catch (error) { console.error("[Admin user status]", error?.message); res.status(503).json({ message: "Could not update this account." }); }
  });

  app.get("/api/admin/usage", async (req, res) => {
    try {
      if (!await owner(req, res)) return;
      const sql = db();
      const [summary, events, topUsers] = await Promise.all([
        sql.query("SELECT COUNT(*)::int AS total_events,COUNT(DISTINCT user_id) FILTER (WHERE created_at >= NOW()-INTERVAL '30 days')::int AS active_users,COUNT(*) FILTER (WHERE created_at >= NOW()-INTERVAL '24 hours')::int AS events_24h,COUNT(DISTINCT user_id) FILTER (WHERE created_at >= NOW()-INTERVAL '24 hours')::int AS active_users_24h FROM public.usage_events"),
        sql.query("SELECT user_email,event_type,route,provider,model,status_code,created_at FROM public.usage_events ORDER BY created_at DESC LIMIT 100"),
        sql.query("SELECT user_email,COUNT(*)::int AS events FROM public.usage_events WHERE created_at >= NOW()-INTERVAL '30 days' GROUP BY user_email ORDER BY events DESC LIMIT 10")
      ]);
      res.set("Cache-Control", "no-store"); res.json({ summary: summary[0] || {}, events, topUsers });
    } catch (error) { console.error("[Admin usage]", error?.message); res.status(503).json({ message: "Could not load usage monitoring data." }); }
  });

  app.use("/api", (req, res, next) => {
    if (/^\/(auth|session|admin|health)(\/|$)/.test(req.path)) return next();
    neonSession(req).then(session => {
      if (!session?.user?.id) return res.status(401).json({ message: "Please sign in to use BUTCHERAI." });
      res.on("finish", async () => {
        try { await db().query("INSERT INTO public.usage_events (user_id,user_email,event_type,route,status_code) VALUES ($1,$2,$3,$4,$5)", [session.user.id,session.user.email || "","api_request",req.path.slice(0,300),res.statusCode]); }
        catch (error) { console.error("[Usage log]", error?.message); }
      });
      next();
    }).catch(() => res.status(401).json({ message: "Please sign in to use BUTCHERAI." }));
  });
}