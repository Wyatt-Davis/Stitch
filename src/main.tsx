import { createRoot } from "react-dom/client";
import { PhoneGate } from "./bindery/phone-gate";
import { detectPhone, readPhoneSignals } from "./bindery/phone";
import "./styles.css";

const root = document.getElementById("root");
// Once, before the app module is fetched, so a phone never flashes the drop zone or starts the engine.
const phone = detectPhone(readPhoneSignals());

if (root) {
  if (phone) {
    createRoot(root).render(<PhoneGate />);
  } else {
    void import("./bindery/app").then(({ BinderyApp }) => {
      createRoot(root).render(<BinderyApp />);
    });
  }
}
