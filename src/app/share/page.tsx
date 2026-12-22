import { ShareTarget } from "@/components/ShareTarget";

// Text shared to Text Studio from another app: Android's share sheet opens this page through the web app manifest's share target.
export default async function SharePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const value = (key: string) => { const raw = params[key]; return ((Array.isArray(raw) ? raw[0] : raw) ?? "").trim(); };
  return <ShareTarget title={value("title")} text={value("text")} url={value("url")} />;
}
