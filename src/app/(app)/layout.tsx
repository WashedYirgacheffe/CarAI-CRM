import { cookies } from "next/headers";
import { AppShell } from "@/components/app-shell";
import { filterModules } from "@/lib/nav";
import { can, requireUser } from "@/server/auth";
import { aiConfigured } from "@/server/ai";
import { voiceConfigured } from "@/server/ai-voice";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await requireUser();
  const menuCollapsed = (await cookies()).get("navmenu")?.value === "collapsed";
  const aiVoice = voiceConfigured()
    ? "ready"
    : user.isOwner || process.env.NODE_ENV !== "production"
      ? "unconfigured"
      : "off";

  return (
    <AppShell
      modules={filterModules(user.permissions)}
      tenantName={user.tenantName}
      user={{ name: user.name, email: user.email, avatarUrl: user.avatarUrl, roleName: user.roleName, isOwner: user.isOwner }}
      menuCollapsed={menuCollapsed}
      ai={can(user, "ai.use") && aiConfigured() ? `crm-ai:${user.id}` : null}
      aiVoice={aiVoice}
    >
      {children}
    </AppShell>
  );
}
