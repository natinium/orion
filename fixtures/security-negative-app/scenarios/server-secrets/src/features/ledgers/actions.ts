"use server";

export const ORION_SECRET_TAIL = "@TAIL@";

export async function syncLedger(): Promise<void> {
  const stripeKey = "sk_live_@STRIPE_TAIL@";
  void stripeKey;
}
