import { getCurrentUser } from "@/server/auth";
import { getBadges, getDueReminders, getRecentNotifications } from "@/server/badges";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({}, { status: 401 });
  const [badges, due, notifs] = await Promise.all([getBadges(user), getDueReminders(user), getRecentNotifications(user)]);
  return Response.json(
    { ...badges, due, notifications: notifs.items, unreadNotifications: notifs.unread },
    { headers: { "Cache-Control": "no-store" } },
  );
}
