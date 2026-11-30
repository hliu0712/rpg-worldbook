import { DEFAULT_LIBRARY } from "../lib/worldbook";

const sampleWorld = DEFAULT_LIBRARY.worlds[0];
const sampleStory = DEFAULT_LIBRARY.sessions[0];
const entryCopy = {
  "entry-rule": [
    "Narrative tone and world rules",
    "Rules that apply in every scene",
    "Keep the tone restrained, damp, and morally gray. Magic always has a cost. Prophecies point to possibilities without giving answers. Characters cannot read minds. NPCs act on what they know, want, and fear.",
  ],
  "entry-mistport": [
    "Mistport Lower Town",
    "The old quarter beneath the tides",
    "The quarter surfaces for four hours after low tide. Rusted iron bridges link buildings, and street lamps burn blue whale oil. Anyone who stays past the third flood bell is taken as an offering to the Deep Tide. A tunnel beneath the Old Customs House leads to the Royal Archives.",
  ],
  "entry-elara": [
    "Elara of Mistport",
    "Information broker · Greytide Guild",
    "Elara knows the Guild's hidden shipping routes. She avoids outright lies but leaves out the most dangerous part. She cannot remove the obsidian ring on her left hand. She wants her sister's name erased from the Guild's list.",
  ],
  "entry-ring": [
    "Sleepless Ring",
    "A royal relic that stores memories",
    "While the wearer sleeps, the ring saves a memory and returns it as a stranger's dream. After every third use, the wearer forgets a name connected to their life.",
  ],
  "entry-greytide": [
    "Greytide Guild",
    "A trading alliance that controls northern sea routes",
    "The Guild trades in spices and whale oil and secretly controls the safe routes through the sea of fog. Its members answer to the Greytide Council, which meets once every seven years.",
  ],
  "entry-quest": [
    "The Third Key to the Old Customs House",
    "In progress · Find the archive entrance",
    "The copper and whalebone keys have been found. The third is supposedly hidden at the Nameless Inn, which stays open at high tide. The quest ends upon entering the cellar beneath the Old Customs House. The key's exact location is unknown.",
  ],
} satisfies Record<string, [string, string, string]>;

const sampleCopy = new Map<string, string>([
  [sampleWorld.name, "Mistport Chronicle"],
  [sampleWorld.genre, "Dark fantasy · Maritime mystery"],
  [sampleStory.title, "Scene 12: An Invitation at Low Tide"],
  [sampleStory.sourceName, "Sample transcript"],
  [sampleStory.summary, "You rescued Loren. Elara offered the location of the Royal Archives entrance in exchange for the Sleepless Ring. You agreed to meet again at the Nameless Inn."],
  [sampleStory.currentScene, "Mistport Lower Town. The first flood bell has just sounded."],
  [sampleStory.openThreads[0], "Find the third key to the Old Customs House"],
  [sampleStory.openThreads[1], "Find out why Elara wants the Sleepless Ring"],
  [sampleStory.openThreads[2], "Find refuge for Loren, who is hiding at the old lighthouse"],
  ["主线", "Main"],
  ["核心", "Core"],
  ["不可违背", "Required"],
  ["当前场景", "Current scene"],
  ["危险", "Danger"],
  ["盟友", "Ally"],
  ["秘密", "Secret"],
  ["任务物品", "Quest item"],
  ["诅咒", "Curse"],
  ["中立", "Neutral"],
  ["秘密组织", "Secret society"],
  ["进行中", "In progress"],
]);

for (const entry of sampleWorld.entries) {
  const copy = entryCopy[entry.id as keyof typeof entryCopy];
  if (!copy) continue;
  sampleCopy.set(entry.title, copy[0]);
  sampleCopy.set(entry.subtitle, copy[1]);
  sampleCopy.set(entry.content, copy[2]);
}

/** Display translations for the bundled fictional example without rewriting saved text. */
export function displayDemoText(worldId: string, value: string, english: boolean): string {
  return english && worldId === sampleWorld.id ? sampleCopy.get(value) ?? value : value;
}
