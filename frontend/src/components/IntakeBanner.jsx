/** On Inventory, admins only: the way into From the floor (review) and team PINs. */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ClipboardCheck } from "lucide-react";
import { api } from "@/lib/api";
import { hasRole } from "@/lib/auth";
import { useAuth } from "@/context/AuthContext";

export default function IntakeBanner() {
  const { user } = useAuth();
  const admin = hasRole(user, "admin");
  const [waiting, setWaiting] = useState(0);

  useEffect(() => {
    if (!admin) return undefined;
    let live = true;
    api
      .get("/intake/review/count")
      .then(({ data }) => live && setWaiting(data.waiting))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [admin]);

  if (!admin) return null;
  if (!waiting) {
    return (
      <Link to="/intake-review" data-testid="intake-banner" className="inline-block text-[13px] text-[var(--ee-magenta)] hover:underline">
        Team PINs →
      </Link>
    );
  }
  return (
    <Link
      to="/intake-review" data-testid="intake-banner"
      className="flex items-center gap-2.5 rounded-[12px] bg-[#f5e8f2] hover:bg-[#efdcea] px-3.5 py-3 text-[13px]"
    >
      <ClipboardCheck size={15} className="text-[var(--ee-magenta)] shrink-0" />
      <span className="mr-auto">{waiting} item{waiting === 1 ? "" : "s"} to approve</span>
      <span className="text-[var(--ee-magenta)] font-medium whitespace-nowrap">Review →</span>
    </Link>
  );
}
