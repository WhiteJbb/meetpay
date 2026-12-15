import { connection } from "next/server";
import { prisma } from "@/lib/prisma";

export const APP_TITLE = "더치페이 정산";
export const MISSING_GROUP_TITLE = "모임을 찾을 수 없어요";

/** 화면 이름과 모임 이름을 탭 제목 한 조각으로 합친다. 모임이 없으면 화면 이름만 노출하지 않는다. */
export function composePageTitle(screen: string | null, groupName: string | null): string {
  if (groupName === null) return MISSING_GROUP_TITLE;
  const name = groupName.trim();
  if (!name) return screen ?? APP_TITLE;
  return screen ? `${screen} · ${name}` : name;
}

type TitleLookup = { name: string; expiresAt: Date } | null;

/** 존재하고 만료되지 않았을 때만 모임 이름을 돌려준다. 읽기 전용: 만료 삭제는 페이지 본문이 맡는다. */
export function activeGroupName(group: TitleLookup, now: number): string | null {
  if (!group || group.expiresAt.getTime() < now) return null;
  return group.name;
}

export async function getGroupNameForTitle(id: string): Promise<string | null> {
  await connection();
  const group = await prisma.group.findUnique({
    where: { id },
    select: { name: true, expiresAt: true },
  });
  return activeGroupName(group, Date.now());
}

export async function getGroupNameForTitleByViewToken(token: string): Promise<string | null> {
  await connection();
  const group = await prisma.group.findUnique({
    where: { viewToken: token },
    select: { name: true, expiresAt: true },
  });
  return activeGroupName(group, Date.now());
}
