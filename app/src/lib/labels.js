// Shared copy and status vocabulary for the factory and supplier portals.
// Hindi strings are kept in [brackets] exactly as the web/ portals showed them.

export const STATUS_LABEL = {
  open: "Open [खुला]",
  matched: "Matched [मिलान हुआ]",
  held: "Held [रोका गया]",
  accepted: "Accepted [स्वीकार]",
  dispatched: "Dispatched [रवाना]",
  delivered: "Delivered [पहुँचा]",
  closed: "Closed [बंद]",
  no_match: "No match [कोई मिलान नहीं]",
  dispatch_failed: "Dispatch failed [भेजने में विफल]",
  cancelled: "Cancelled [रद्द]",
};

export const OFFER_LABEL = {
  offered: "Offered [प्रस्ताव]",
  held: "Held [रोका गया]",
  accepted: "Accepted [स्वीकार]",
  rejected: "Rejected [अस्वीकार]",
  expired: "Expired [समय समाप्त]",
  delivered: "Delivered [पहुँचा]",
};

export const URGENCY_LABEL = {
  line_down: "Line down [लाइन बंद]",
  critical: "Critical [गंभीर]",
  planned: "Planned [योजनाबद्ध]",
};

export const STEPS = ["open", "matched", "held", "accepted", "dispatched", "delivered", "closed"];

// Side states are drawn on the nearest main step.
export const SIDE_DISPLAY = { no_match: "open", dispatch_failed: "matched", cancelled: null };

export const SIDE_NOTE = {
  no_match: {
    tone: "warning",
    text: "No supplier within radius yet. We will match again when new stock appears. [पास में कोई स्टॉक नहीं — नया स्टॉक आने पर फिर खोजेंगे]",
  },
  dispatch_failed: {
    tone: "warning",
    text: "The supplier could not dispatch. We are offering the next supplier. [आपूर्तिकर्ता भेज नहीं पाया — अगला विकल्प दिया जा रहा है]",
  },
  cancelled: { tone: "info", text: "This request was cancelled. [यह अनुरोध रद्द हो चुका है]" },
};

export const TERMINAL = ["closed", "cancelled"];
export const NO_CANCEL = ["delivered", "closed", "cancelled"];

export const MAX_QTY = 10000;
export const MAX_PART_CHARS = 200;
