import { cookies } from "next/headers";

export default async function Dashboard() {
  "use cache";
  const store = await cookies();
  return <main>{store.get("session")?.value ?? "anon"}</main>;
}
