import { redirect } from "next/navigation";

/** Projects moved to /projects (unified project lifecycle). */
export default function LegacyProjects() {
  redirect("/projects");
}
