// The ten SpareSetu feature pages. `slug` is the /features/:name route segment.
import DowntimeMeter from "../../components/features/DowntimeMeter.jsx";
import Substitution from "../../components/features/Substitution.jsx";
import Trust from "../../components/features/Trust.jsx";
import Forecast from "../../components/features/Forecast.jsx";
import Telemetry from "../../components/features/Telemetry.jsx";
import PickupRoute from "../../components/features/PickupRoute.jsx";
import Auction from "../../components/features/Auction.jsx";
import MutualAid from "../../components/features/MutualAid.jsx";
import Anomaly from "../../components/features/Anomaly.jsx";
import VoiceOrder from "../../components/features/VoiceOrder.jsx";

export const FEATURES = [
  {
    slug: "downtime_meter",
    title: "Downtime Cost Meter",
    summary: "Live rupee cost of a stopped line, and what it would cost if the part arrives in time.",
    Component: DowntimeMeter,
  },
  {
    slug: "substitution",
    title: "Substitution Advisor",
    summary: "When the exact part is out of stock nearby, see which alternates match on the critical specs.",
    Component: Substitution,
  },
  {
    slug: "trust",
    title: "Supplier Trust Score",
    summary: "A 0 to 100 score for a supplier, built from delivery, stock accuracy and offer acceptance.",
    Component: Trust,
  },
  {
    slug: "forecast",
    title: "Demand Forecast and Reorder Advisor",
    summary: "A 30-day demand forecast per part, with safety stock, reorder points and hold advice.",
    Component: Forecast,
  },
  {
    slug: "telemetry",
    title: "Pre-Breakdown Alert",
    summary: "Machines drifting from their own baseline, with draft spare-part requests for a person to confirm.",
    Component: Telemetry,
  },
  {
    slug: "pickup_route",
    title: "Consolidated Pickup Planner",
    summary: "One trip that visits every supplier and returns to the factory, shortest time first.",
    Component: PickupRoute,
  },
  {
    slug: "auction",
    title: "Fast Reverse Auction",
    summary: "Nearby suppliers bid on price and ETA; the best score gets the hold.",
    Component: Auction,
  },
  {
    slug: "mutual_aid",
    title: "Mutual-Aid Pool",
    summary: "Factories in a cluster pledge spare stock to each other, with fair-use limits on borrowing.",
    Component: MutualAid,
  },
  {
    slug: "anomaly",
    title: "Counterfeit and Anomaly Check",
    summary: "Flags suspicious supplier listings for human review before they are shown as available.",
    Component: Anomaly,
  },
  {
    slug: "voice_order",
    title: "Voice and Text Order",
    summary: "Describe a part by voice or text in English, Hindi or Marathi, and review the parsed draft.",
    Component: VoiceOrder,
  },
];

export function featureBySlug(slug) {
  return FEATURES.find((f) => f.slug === slug) || null;
}
