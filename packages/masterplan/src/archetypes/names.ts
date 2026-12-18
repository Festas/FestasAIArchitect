import type { Rng } from "../rng.js";

interface Culture {
  pre: string[]; suf: string[]; people: string[]; titles: string[];
  adjectives: string[]; trades: string[];
}

const MARK: Culture = {
  pre: ["Alder", "Ash", "Bram", "Brook", "Cinder", "Clover", "Dun", "Elder", "Fenn", "Gold", "Grey", "Hazel", "Heron", "Hollow", "Iron", "Kettle", "Linden", "Lark", "Marrow", "Mill", "Moss", "Oaken", "Quill", "Rook", "Sallow", "Thistle", "Tansy", "Thorn", "Wren", "Willow", "Amber", "Barley", "Bell", "Cobble", "Dove", "Ember", "Flint", "Gable", "Harrow", "Juniper", "Kestrel", "Lantern", "Marl", "Nettle", "Otter", "Pewter", "Rowan", "Sparrow", "Tallow", "Vesper", "Wick"],
  suf: ["ford", "stead", "bury", "haven", "wick", "holm", "moor", "ham", "well", "gate", "hall", "mere", "combe", "ton", "ley", "field", "bridge", "brook", "wood", "cross", "stone", "worth", "marsh", "hythe", "thorpe"],
  people: ["Aldric", "Brannoch", "Cedrin", "Dorrel", "Edda", "Fenwick", "Gisla", "Hartmund", "Ilsa", "Jorrin", "Kenna", "Lothar", "Maren", "Nolwen", "Oswin", "Perrin", "Quentil", "Rosamund", "Sigrun", "Tamsin", "Ulric", "Wenna"],
  titles: ["Margrave", "Reeve", "Warden", "Steward", "Abbess", "Burgher", "Castellan", "Alderman"],
  adjectives: ["Old", "Upper", "Lower", "Gilded", "Quiet", "Crooked", "Sunlit", "Mossy", "Lantern", "Silver", "Hollow", "Windy", "Bright", "Brindle", "Amber", "Salt", "Cinder", "Fair"],
  trades: ["Tanners", "Weavers", "Smiths", "Coopers", "Dyers", "Potters", "Chandlers", "Ropemakers", "Glovers", "Brewers", "Millers", "Masons", "Carters", "Fletchers"]
};
const NORSE: Culture = {
  pre: ["Skar", "Vind", "Hrim", "Dal", "Fjor", "Grim", "Hav", "Jar", "Kald", "Ly", "Nor", "Orm", "Sig", "Stor", "Tind", "Ulf", "Vard", "Bjorn", "Eld", "Rav", "Sol", "Tor"],
  suf: ["vik", "heim", "fjord", "stad", "by", "holt", "nes", "berg", "dal", "ness", "gard", "haug", "voll", "sund"],
  people: ["Arnulf", "Bera", "Eirik", "Frida", "Gunnar", "Hild", "Ivar", "Jorun", "Knut", "Liv", "Magnhild", "Njal", "Ragna", "Sten", "Thyra", "Ulrika"],
  titles: ["Jarl", "Skald", "Thane", "Lawspeaker", "Shipwright", "Chief"],
  adjectives: ["Frost", "Raven", "Long", "Grey", "Storm", "Amber", "Iron", "Bright", "Salt", "Cold", "Pine", "Ember"],
  trades: ["Shipwrights", "Smiths", "Fishers", "Rope-walkers", "Brewers", "Hunters", "Carvers", "Weavers", "Charcoal burners"]
};
const DESERT: Culture = {
  pre: ["Qas", "Sah", "Zar", "Mar", "Kha", "Ish", "Tal", "Nub", "Sur", "Amar", "Dur", "Ras", "Bel", "Kes", "Mer", "Oma", "Tam", "Yas", "Hel", "Safi"],
  suf: ["ra", "bad", "at", "un", "ir", "khet", "mesh", "dar", "sar", "ana", "eth", "ria", "mun", "tep", "ahl"],
  people: ["Amun", "Bastet", "Cyrene", "Dahlia", "Eshan", "Farid", "Ghada", "Hakim", "Idris", "Jamila", "Khalid", "Layla", "Nasir", "Omara", "Rashid", "Safiya"],
  titles: ["Vizier", "Sultana", "Caravan-master", "Emir", "Architect", "High Scribe"],
  adjectives: ["Golden", "Dusty", "Rose", "Amber", "Sunken", "Whispering", "Bright", "Copper", "Sandy", "Painted", "Cool"],
  trades: ["Spice merchants", "Glassblowers", "Weavers", "Water-bearers", "Potters", "Dyers", "Scribes", "Coppersmiths"]
};
const WA: Culture = {
  pre: ["Sora", "Hana", "Kiri", "Mizu", "Tsuki", "Yama", "Kaze", "Shira", "Akane", "Fuji", "Take", "Sumi", "Haru", "Aki", "Natsu", "Yuki", "Kumo", "Tora"],
  suf: ["no-mori", "gawa", "mura", "dera", "zaka", "hara", "yama", "sato", "ura", "bashi", "kawa", "ike"],
  people: ["Akira", "Chiyo", "Daichi", "Emi", "Haruka", "Isamu", "Kaoru", "Miyu", "Noboru", "Rin", "Sakura", "Tomoe", "Yoshi"],
  titles: ["Abbot", "Lord", "Priestess", "Master carpenter", "Gardener", "Elder"],
  adjectives: ["Pale", "Blossom", "Misty", "Quiet", "Willow", "Moonlit", "Bamboo", "Crane", "Jade", "Hidden"],
  trades: ["Lantern makers", "Tea growers", "Potters", "Paper makers", "Carpenters", "Weavers", "Gardeners"]
};
const JUNGLE: Culture = {
  pre: ["Xa", "Tul", "Ix", "Ko", "Cha", "Yax", "Pak", "Uay", "Nak", "Zul", "Moc", "Chi", "Tik"],
  suf: ["lan", "tun", "chen", "mal", "pan", "xul", "kin", "ba", "tal", "chak", "uc"],
  people: ["Ahau", "Balam", "Chel", "Itzel", "Kukul", "Mayel", "Naab", "Zac", "Yaxun", "Ixchel"],
  titles: ["High Priest", "Star-reader", "Jaguar Lord", "Keeper of the Calendar", "Stonecutter"],
  adjectives: ["Green", "Veiled", "Sunken", "Vine", "Orchid", "Jaguar", "Mist", "Rain", "Moss", "Hidden"],
  trades: ["Stonecutters", "Feather-weavers", "Cacao growers", "Potters", "Star-readers", "Hunters"]
};
const DWARF: Culture = {
  pre: ["Gran", "Kor", "Bor", "Hald", "Rok", "Tarn", "Varn", "Dur", "Orm", "Brund", "Hald", "Stal", "Garr", "Dorn", "Thun"],
  suf: ["hold", "helm", "deep", "forge", "gard", "delve", "mount", "hall", "vault", "rock", "stead"],
  people: ["Barundin", "Dagna", "Eldrik", "Fargrim", "Gudrun", "Haldor", "Ingvar", "Korgan", "Mirna", "Orsa", "Thrud"],
  titles: ["Forge-master", "Delver", "Thane", "Runesmith", "Hall-keeper"],
  adjectives: ["Deep", "Ember", "Iron", "Black", "Coal", "Echo", "Slate", "Anvil", "Copper", "Granite"],
  trades: ["Smiths", "Delvers", "Stonewrights", "Gem-cutters", "Runesmiths", "Brewers", "Miners"]
};
const ELF: Culture = {
  pre: ["Ael", "Syl", "Lor", "Thal", "Eri", "Il", "Nim", "Vael", "Sael", "Ir", "Oris", "Lia", "Cel", "Fae"],
  suf: ["indel", "orien", "wyn", "avel", "adar", "aris", "isil", "enor", "anor", "ithil", "orel", "elle"],
  people: ["Aerith", "Belisar", "Caelum", "Dae", "Elowen", "Faelar", "Galadwen", "Ilyria", "Lirael", "Mirien", "Nariel", "Seren", "Tamsil"],
  titles: ["Lorekeeper", "Moonwarden", "Singer", "Starwatcher", "Gardener-queen"],
  adjectives: ["Silver", "Pale", "Starlit", "Moonlit", "Whispering", "Dawn", "Gleaming", "Veiled", "Evergreen"],
  trades: ["Singers", "Bowyers", "Lamp-weavers", "Healers", "Gardeners", "Scribes", "Silversmiths"]
};
const LATIN: Culture = {
  pre: ["Aur", "Cael", "Dor", "Fer", "Hel", "Luc", "Mar", "Nov", "Sol", "Val", "Ver", "Cor", "Lun", "Ori", "Sept"],
  suf: ["ia", "ium", "opolis", "ona", "entum", "ara", "essa", "anum", "ona", "etra"],
  people: ["Aurelia", "Cassian", "Drusilla", "Eutropius", "Flavia", "Gaius", "Hadrian", "Livia", "Marcellus", "Octavia", "Placidus", "Tiberia"],
  titles: ["Consul", "Prefect", "Archon", "Curator", "High Priestess", "Magistrate"],
  adjectives: ["Marble", "Gilded", "Sacred", "Radiant", "Solemn", "Laurel", "Olive", "Porphyry", "Ivory"],
  trades: ["Stonecutters", "Mosaicists", "Bronzesmiths", "Scribes", "Olive pressers", "Sculptors", "Heralds"]
};

const CULTURE_OF: Record<string, Culture> = {
  timber_town: MARK, gothic_stone: MARK, nordic: NORSE, sunlit_sandstone: DESERT, terracotta_mesa: DESERT, sakura_shrine: WA, jungle_ruin: JUNGLE,
  deep_dwarven: DWARF, harbor_brick: MARK, steam_copper: MARK, pale_elven: ELF, dark_fortress: NORSE, bamboo_grove: WA, prismarine_deep: ELF, royal_marble: LATIN
};

const DISTRICT_NOUNS: Record<string, string[]> = {
  core: ["Crown Ward", "Keepside", "High Ward", "Inner Close", "Banner Hill", "Old Seat"],
  market: ["Market", "Cross", "Exchange", "Bazaar", "Stalls", "Mart"],
  residential: ["Row", "Hill", "Green", "Ward", "Quarter", "Rise", "Gardens", "Steps"],
  craft: ["Yard", "Walk", "Works", "Lane", "Row", "Forge Quarter", "Mews"],
  farm: ["Fields", "Acres", "Meadows", "Holdings", "Commons", "Patchwork", "Leas"],
  sacred: ["Close", "Precinct", "Court", "Rise", "Sanctuary", "Cloister"],
  military: ["Yard", "Bastion", "Garrison", "Ward", "Barbican", "Muster Field"],
  harbor: ["Quay", "Wharf", "Docks", "Moorings", "Landing", "Strand"],
  outskirts: ["End", "Gate", "Cross", "Green", "Meads", "Fringe"],
  ruin: ["Reach", "Hollow", "Rubble", "Wastes", "Ashlands", "Ruins"],
  garden: ["Gardens", "Beds", "Close", "Orchard", "Terraces", "Walks"],
  civic: ["Square", "Court", "Forum", "Hall Ward", "Commons"]
};

/** Invents names from word banks of the kit's culture; never repeats a name within one plan. */
export class Namer {
  private readonly used = new Set<string>();
  private readonly c: Culture;
  constructor(private readonly rng: Rng, kit: string) { this.c = CULTURE_OF[kit] ?? MARK; }

  private unique(make: () => string): string {
    for (let i = 0; i < 40; i++) {
      const n = make();
      if (!this.used.has(n)) { this.used.add(n); return n; }
    }
    const n = `${make()} ${this.used.size + 2}`;
    this.used.add(n);
    return n;
  }
  private compound(): string {
    const pre = this.rng.pick(this.c.pre), suf = this.rng.pick(this.c.suf).replace(/-/g, "");
    return pre.toLowerCase().endsWith(suf[0]!) ? pre + suf.slice(1) : pre + suf;
  }
  settlement(): string {
    return this.unique(() => {
      const base = this.compound();
      return this.rng.chance(0.2) ? `${this.rng.pick(this.c.adjectives)} ${base}` : base;
    });
  }
  place(): string { return this.unique(() => this.compound()); }
  person(): string { return this.rng.pick(this.c.people); }
  title(): string { return this.rng.pick(this.c.titles); }
  adjective(): string { return this.rng.pick(this.c.adjectives); }
  trade(): string { return this.rng.pick(this.c.trades); }

  district(role: string): string {
    const nouns = DISTRICT_NOUNS[role] ?? DISTRICT_NOUNS.residential!;
    return this.unique(() => {
      const noun = this.rng.pick(nouns), r = this.rng.next();
      if (role === "craft" && r < 0.6) return `${this.rng.pick(this.c.trades)} ${noun}`.slice(0, 38);
      if (r < 0.45) return `${this.rng.pick(this.c.adjectives)} ${noun}`;
      if (r < 0.75) return `${this.rng.pick(this.c.pre)}${this.rng.pick(["wick", "gate", "end", "hill", "side", "ward"])} ${noun}`.slice(0, 38);
      return `${this.person()}'s ${noun}`;
    });
  }
}

export interface LoreSeed { name: string; founder: string; title: string; neighbour: string; year: number }

/** A few lines of invented history for the chronicle, tuned to the archetype's mood. */
export function chronicleLines(archetype: string, n: Namer, rng: Rng, name: string, extras: Record<string, string> = {}): string[] {
  const founder = n.person(), title = n.title(), other = n.place(), year = rng.int(112, 880), later = year + rng.int(40, 190);
  const trade = n.trade().toLowerCase();
  switch (archetype) {
    case "citadel_city": return [
      `Year ${year}: ${title} ${founder} raised a timber keep on the hill and called the settlement ${name}.`,
      `Year ${later}: traders gathered under the castle walls, and the first ring of stone houses followed.`,
      `Year ${later + rng.int(20, 90)}: the great wall was drawn around town and market, leaving the fields outside to the farmers.`,
      `The ${trade} of ${name} still pay their dues at the market cross each spring.`
    ];
    case "temple_complex": return [
      `Pilgrims first walked here in year ${year}, following ${title} ${founder} towards the light on the horizon.`,
      `Over three generations the processional way was paved, and every terrace was raised by hand.`,
      `${extras.deity ?? "The old gods"} are still honoured at the solstice, when the avenue fills from gate to sanctum.`
    ];
    case "terraced_hill_town": return [
      `${name} began as a few goat-herd huts on the sunny slope in year ${year}.`,
      `Each lane follows a terrace cut by ${trade}, and every house borrows its neighbour's roof as a garden.`,
      `The tower on the crest doubles as a beacon and a bell tower.`
    ];
    case "harbor_town": return [
      `Year ${year}: ${founder} moored the first boats at ${name} and dug the first quay.`,
      `Year ${later}: the warehouses crowded the shore and a lighthouse replaced the old signal fire.`,
      `Fish, salt and timber keep the quays busy; ${other} lies a day's sail away.`
    ];
    case "organic_village": return [
      `${name} grew around a spring and a chapel, house by house, lane by lane.`,
      `The green is older than any record; the oldest tree is said to have been planted by ${founder}.`,
      `Farmsteads scattered across the fields all send their children to the same well.`
    ];
    case "fortress_stronghold": return [
      `Year ${year}: ${title} ${founder} fortified the ridge above the pass and named it ${name}.`,
      `The curtain wall was rebuilt twice after sieges; the old gate still bears the scars.`,
      `A camp of soldiers and smiths lives below the walls, and the barracks never sleep.`
    ];
    case "monastery_gardens": return [
      `Year ${year}: ${founder} and twelve companions founded ${name} beside a clear spring.`,
      `Monks copied books in the scriptorium, tended herbs, and kept the fish ponds stocked for fast days.`,
      `The outer farms feed the abbey and the pilgrims who stop at its gate.`
    ];
    case "ruined_realm": return [
      `${name} was once the seat of ${title} ${founder}, until the long winter of year ${later}.`,
      `The wall breaks where the last defenders fell; vines and moss reclaimed the avenues.`,
      `Travellers speak of lights in the old halls, and of a small settlement that has begun to rebuild.`
    ];
    case "mining_town": return [
      `Year ${year}: prospectors struck a rich seam at ${name} and the first headframe went up within a season.`,
      `Terraces of spoil and rails now climb the pit wall; the ${trade} keep the shafts supplied.`,
      `The foundry fires burn day and night.`
    ];
    default: return [`${name} was founded in year ${year}.`];
  }
}
