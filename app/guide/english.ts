import type { GUIDE_SECTIONS } from "../../lib/usage-guide";

export const GUIDE_SECTIONS_EN: typeof GUIDE_SECTIONS = [
  {
    id: "rules",
    title: "World rules",
    when: "Set boundaries for the story and decide what the GM should always read.",
    steps: [
      "Open Worldbook and choose the Rules category.",
      "Open a rule to read it. Choose Edit entry to change its text, visibility, or priority.",
    ],
    example: "Let me make the final call on bargains and allegiances.",
    caution: "Keep player-facing rules separate from GM secrets.",
  },
  {
    id: "story",
    title: "Smart saves and manual review",
    when: "Choose how to save your campaign or import a story.",
    steps: [
      "Open Settings to choose Smart or Manual for the current world. Smart saves at event boundaries. Manual saves on request.",
      "Open Import a story on the overview page. Paste a transcript or choose a text file.",
      "Copy the import prompt to your local MCP client. Review the save result and any flagged conflicts.",
    ],
    example: "Save this scene and keep the original transcript.",
    caution: "Keep a copy of the original transcript when moving between apps.",
  },
  {
    id: "continue",
    title: "Resume a campaign",
    when: "Continue your existing story from its latest save.",
    steps: [
      "Select the world on the overview page.",
      "Choose Copy resume prompt, or open View resume pack to add the player's next action and inspect the context.",
      "Paste the prompt into a connected MCP client. Check the active branch and pending choices before continuing.",
    ],
    example: "Pick up from this save. Ask me about any choices that are still open.",
    caution: "The resume pack restores the saved state. Keep unsubmitted transcripts handy.",
  },
  {
    id: "offscreen",
    title: "Offscreen world",
    when: "Record what NPCs and factions want to achieve away from the player.",
    steps: [
      "Open Offscreen world. Add an actor, objective, resources, and obstacles.",
      "To advance time, choose a duration and copy the simulation prompt.",
      "Review the proposed outcomes before they become part of the story.",
    ],
    example: "Advance a week and show me what the factions might do.",
    caution: "Progress describes the agenda. Review the outcome separately.",
  },
  {
    id: "history",
    title: "History, branches, and rewind",
    when: "Find an earlier moment or explore a different outcome.",
    steps: [
      "Open Timeline to see the current branch. Use Story records to read the original text.",
      "Use Branches and checkpoints to switch branches or start a new one from a checkpoint.",
      "Compare two branches to see their common history and later changes.",
    ],
    example: "Show me what changed after the scene at the inn.",
    caution: "Check the active branch before making a new save.",
  },
  {
    id: "maintenance",
    title: "Backups and storage",
    when: "Move your worlds to another device or keep an offline copy.",
    steps: [
      "Open Settings and choose Export JSON backup.",
      "To load a saved copy, open Restore JSON backup and select the file.",
      "Use Storage and history to search past records or archive old checkpoints.",
    ],
    example: "Export a copy before starting a new branch.",
    caution: "Restoring a backup replaces the current local worldbook.",
  },
];
