// A NoPayStation PlayStation 3 catalogue for the tests: a paid game, a free one, a title it cannot
// supply, and a paid game whose key it lacks; and an add-ons catalogue holding the free game's unlock.

const HEADER =
  "Title ID\tRegion\tName\tPKG direct link\tRAP\tContent ID\t" +
  "Last Modification Date\tDownload .RAP file\tFile Size\tSHA256\r\n";

export const TSV =
  HEADER +
  // A paid game: its package and its licence key.
  "NPUB30024\tUS\t1942: Joint Strike\thttp://zeus.dl.playstation.net/cdn/UP0102/NPUB30024_00/AbCdEf.pkg\t" +
  "1763B2473C1553028847437992400021\tUP0102-NPUB30024_00-1942JOINTSTRIKE0\t2017-11-14 22:13:47\t\t134156736\t\r\n" +
  // A free game: no licence needed.
  "NPEB00001\tEU\tFree Game\thttp://ares.dl.playstation.net/cdn/EP0001/NPEB00001_00/Free.pkg\t" +
  "NOT REQUIRED\tEP0001-NPEB00001_00-FREEGAME00000000\t\t\t20000000\t\r\n" +
  // No package: the catalogue knows the title and cannot supply it.
  "BCUS98181\tUS\tStarhawk Ultimate Edition\tMISSING\tMISSING\t" +
  "UP9000-BCUS98181_00-ULTIMA0000000000\t\t\t25333088\t\r\n" +
  // A size written as decimal gigabytes, and a key the catalogue lacks.
  "BLUS30001\tUS\tBig Adventure\thttp://ares.dl.playstation.net/cdn/abc.pkg?x=1\t" +
  "MISSING\tUP0000-BLUS30001_00-BIGADV0000000000\t\t\t4.7\t\r\n";

/** The add-ons catalogue: the free game's unlock, an add-on pack's unlock, and an ordinary add-on. */
export const ADD_ONS_TSV =
  HEADER +
  "NPEB00001\tEU\tFree Game - Bonus Pack Unlock Key\thttp://ares.dl.playstation.net/cdn/EP0001/NPEB00001_00/Pack.pkg\t" +
  "22222222222222222222222222222222\tEP0001-NPEB00001_00-FREEGAMEPACK0000\t\t\t102400\t\r\n" +
  "NPEB00001\tEU\tFree Game Full Game Unlock\thttp://ares.dl.playstation.net/cdn/EP0001/NPEB00001_00/Unlock.pkg\t" +
  "AF521789F9BA4E167962F953BFA04100\tEP0001-NPEB00001_00-FREEGAMEFULL0000\t\t\t6080\t\r\n" +
  "NPUB30024\tUS\t1942: Joint Strike - Map Pack\thttp://zeus.dl.playstation.net/cdn/UP0102/NPUB30024_00/Maps.pkg\t" +
  "33333333333333333333333333333333\tUP0102-NPUB30024_00-1942MAPPACK00000\t\t\t102400\t\r\n";
