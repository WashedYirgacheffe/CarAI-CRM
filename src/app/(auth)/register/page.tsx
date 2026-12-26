import type { Metadata } from "next";
import Link from "next/link";
import { getRegistrationMode } from "../actions";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "注册企业" };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  const mode = await getRegistrationMode();

  if (mode === "closed") {
    return (
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-normal tracking-tight">暂未开放自助注册</h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            本系统已设置为仅限企业管理员开户或受邀注册。如需使用账号，请联系企业管理员在「设置 → 成员管理」中为您创建子账号。
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          已有账号？{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            返回登录
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-normal tracking-tight">
          {mode === "bootstrap" ? "初始化企业账号" : mode === "invite" ? "受邀注册企业" : "注册企业账号"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {mode === "invite"
            ? "凭邀请码创建企业主账号，之后可在「设置 → 成员」里为业务员开子账号。"
            : "注册人即为企业主账号，之后可在「设置 → 成员」里为业务员开子账号。"}
        </p>
      </div>
      <RegisterForm requireInvite={mode === "invite"} />
      <p className="text-sm text-muted-foreground">
        已有账号？{" "}
        <Link href="/login" className="font-medium text-primary hover:underline">
          去登录
        </Link>
      </p>
    </div>
  );
}
