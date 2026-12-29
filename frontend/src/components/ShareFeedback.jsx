import { useEffect } from "react";
import { useAuth } from "@/context/AuthContext";

const SCRIPT_SRC = "https://one.taistu.com/share-feedback.js";
// Public key for this portal's widget. It only works on one.elegantexchange.co.
const KEY = "pk_4J5Qv1oSG7-wNKtDK0UzTDQwNMBySm86";

/** The Share feedback button from TAĪSTU. Notes go straight to Taī. Shows only inside the signed-in app. */
export default function ShareFeedback() {
  const { user } = useAuth();

  useEffect(() => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.dataset.key = KEY;
    script.defer = true;
    document.body.appendChild(script);
    return () => {
      window.TaistuFeedback?.destroy?.();
      script.remove();
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    const who = { name: user.name || "", email: user.email || "" };
    if (window.TaistuFeedback?.identify) window.TaistuFeedback.identify(who);
    else {
      const t = setTimeout(() => window.TaistuFeedback?.identify?.(who), 1500);
      return () => clearTimeout(t);
    }
  }, [user]);

  return null;
}
