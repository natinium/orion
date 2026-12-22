import { db } from "@/db";
import { todos } from "@/db/schema";
import { count } from "drizzle-orm";

export default async function TodosPage() {
  const rows = await db.select({ total: count() }).from(todos);
  return <main>{rows[0]?.total}</main>;
}
