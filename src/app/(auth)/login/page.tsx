import type { Metadata } from "next";
import Link from "next/link";
import { getRegistrationMode } from "../actions";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "登录" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const [{ next }, regMode] = await Promise.all([searchParams, getRegistrationMode()]);
  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-normal tracking-tight">登录</h1>
        <p className="text-sm text-muted-foreground">使用企业账号邮箱登录。</p>
      </div>
      <LoginForm next={typeof next === "string" ? next : undefined} />
      {regMode !== "closed" ? (
        <p className="text-sm text-muted-foreground">
          还没有企业账号？{" "}
          <Link href="/register" className="font-medium text-primary hover:underline">
            {regMode === "invite" ? "使用邀请码注册" : "创建企业账号"}
          </Link>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">如需开通子账号，请联系企业管理员在后台创建。</p>
      )}
    </div>
  );
}
