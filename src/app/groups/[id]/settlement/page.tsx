import type { Metadata } from "next";
import { composePageTitle, getGroupNameForTitle } from "@/lib/pageTitle";
import { notFound } from "next/navigation";
import { ensureViewToken, getActiveGroupById } from "@/lib/group";
import SettlementView from "@/components/SettlementView";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: composePageTitle("정산 결과", await getGroupNameForTitle(id)) };
}

export default async function SettlementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const group = await getActiveGroupById(id);
  if (!group) notFound();

  const viewToken = await ensureViewToken(group);

  return <SettlementView group={group} viewToken={viewToken} readOnly={false} />;
}
