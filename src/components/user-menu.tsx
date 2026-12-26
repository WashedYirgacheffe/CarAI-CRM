"use client";

import Link from "next/link";
import { LogOut, UserRound } from "@/components/icons";
import { EntityAvatar } from "@/components/crm/entity-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logoutAction } from "@/app/(auth)/actions";
import { disableBrowserPush } from "@/lib/browser-push";

export function UserMenu({
  name,
  email,
  avatarUrl,
  roleName,
  isOwner,
}: {
  name: string;
  email: string;
  avatarUrl?: string | null;
  roleName: string;
  isOwner: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="h-9 gap-2 px-1 md:h-10 md:pr-3 md:pl-1" aria-label="账号菜单">
          <EntityAvatar src={avatarUrl} name={name} size="sm" shape="circle" />
          <span className="hidden text-sm sm:inline">{name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <p className="font-medium">{name}</p>
          <p className="truncate text-xs text-muted-foreground">{email}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isOwner ? "主账号 · " : ""}
            {roleName}
          </p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings/profile">
            <UserRound />
            个人资料
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <form
          action={async () => {
            await disableBrowserPush({ persistOptOut: false }).catch(() => {});
            await logoutAction();
          }}
        >
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full">
              <LogOut />
              退出登录
            </button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
