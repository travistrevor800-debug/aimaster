import aiModule from "./ai.js";
import socialSync from "./socialSync.js";
import magicHour from "./magicHour.js";

export default {
  name: "BUTCHERAI",
  version: "0.2.0",

  modules: [
    socialSync,
    aiModule,
    magicHour,
  ],
};
