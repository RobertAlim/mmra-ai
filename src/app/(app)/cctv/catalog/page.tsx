import { redirect } from "next/navigation";

/** The catalog moved to Pricing & Suppliers → Items (Phase 5). */
export default function CatalogMoved() {
  redirect("/pricing/items");
}
