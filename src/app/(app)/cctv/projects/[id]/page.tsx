import { redirect } from "next/navigation";

export default async function LegacyProject({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/projects/${(await params).id}`);
}
