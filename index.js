import aiModule from "./ai.js";
import socialSync from "./socialSync.js";
import magicHour from "./magicHour.js";
import wan22 from "./wan22.js";
import replicate from "./replicate.js";

export default {
  name: "BUTCHERAI",
  version: "0.2.0",

  modules: [
    socialSync,
    aiModule,
    magicHour,
    wan22,
    replicate,
  ],
};
