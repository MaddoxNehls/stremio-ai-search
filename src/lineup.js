/**
 * The channels worth having, picked by hand from the free services: English,
 * watchable, and each once. `Name|other name` where services call it something else.
 */
export const LINEUP = [
  ["Sports", `
    NFL Channel; ESPN8: The Ocho; NBC Sports NOW; FOX Sports|FOX Sports on Tubi; CBS Sports HQ; The NBA Channel; MLB Channel|MLB; NHL; Formula 1 Channel; UFC;
    NASCAR Channel|NASCAR; PGA Tour; UEFA Champions League|UEFA.tv; FIFA+; CBS Sports Golazo Network|Golazo Network; Scripps Sports Network; Women's Sports Network; MiLB;
    WWE Superstar Central; CW Presents WWE NXT; Watch AEW; TNA Wrestling|TNA Wrestling Channel; HBO Boxing; Top Rank Classics; DAZN Ringside; PFL|PFL MMA; Bellator MMA; One Championship TV;
    MotoGP Channel; NHRA TV; FloRacing 24/7; MotoAmerica TV; Big 12 Studios; ACC Digital Network|ACCDN; Pac-12 Channel; fubo Sports Network; beIN SPORTS XTRA; Yahoo! Sports Network; Stadium;
    DraftKings Network|DraftKings; The Jim Rome Show; GolfPass; DP World Tour; TennisChannel 2|T2; PickleballTV; RugbyPass TV; Team USA TV; Red Bull TV; SURFER TV; World Poker Tour; Billiard TV; Monster Jam`],
  ["News", `
    NBC News NOW; ABC News Live; CBS News 24/7; CNN HEADLINES; LiveNOW from FOX; BBC News; Sky News; Scripps News; Bloomberg TV+; Yahoo Finance; TODAY All Day; FOX Weather; AccuWeather NOW`],
  ["Movies", `
    Paramount Movie Channel; Miramax Movie Channel; MovieSphere|MovieSphere by Lionsgate; Universal Movies; Pluto TV Recent Releases; Pluto TV Spotlight; Pluto TV Trending Now; Pluto TV Action; Universal Action; 50 Cent Action; Pluto TV Comedy; BET Comedy Movies;
    Pluto TV Thrillers; Pluto TV Crime Movies; Pluto TV Drama; Pluto TV Romance; Pluto TV Horror; Pluto TV Terror; Scares by Shudder; Universal Monsters; Pluto TV Fantastic; Pluto TV Cult Films; Pluto TV Icons;
    70s Cinema; 80s Rewind; 90s Throwback; 00s Replay; Star Trek: The Motion Pictures; CINEVAULT: Classics; Movie Hub; Movie Hub Action; Hallmark Movies & More Holiday Favorites; Pluto TV Westerns`],
  ["Comedy", `
    SNL Vault; Comedy Central Pluto TV; Conan O'Brien TV; Jimmy Fallon TV; Letterman TV; The Conners; Ghosts; Cheers; Frasier; Family Ties; Hit Sitcoms; UPN Sitcoms Pluto TV; TV Land Sitcoms; Anger Management; Saved by the Bell; Portlandia; MADtv; ALF;
    America's Funniest Home Videos; Whose Line Is It Anyway; Penn & Teller: Fool Us|Penn & Teller: Fool Us (CW); Tosh.0; Ridiculousness; Mystery Science Theater 3000|MST3K; RiffTrax; Hot Ones; MrBeast; FailArmy; Just for Laughs GAGS; Comedy Dynamics; Dry Bar Comedy; The Graham Norton Show; BBC Comedy`],
  ["Drama", `
    Law & Order; CSI; CSI: Miami; CSI: NY; Criminal Minds; Blue Bloods; Chicago Med; Narcos; Designated Survivor; Supernatural Drama; Beverly Hills 90210; Dawson's Creek; Heartland; Nip/Tuck; Third Watch; Weeds & Nurse Jackie; Jane the Virgin; Baywatch; 21 Jump Street; Nash Bridges;
    BBC Drama|BBC Drama Classics; Stories by AMC; ION; ION Plus; Midsomer Murders; Murdoch Mysteries; Silent Witness & New Tricks|Silent Witness and New Tricks; BritBox Mysteries; Acorn TV Mysteries`],
  ["Sci-Fi and Horror", `
    Star Trek; Star Trek: The Next Generation; Star Trek: Deep Space Nine; Star Trek: Voyager; Star Trek: Enterprise; The Walking Dead Universe; The X-Files; The Twilight Zone; Stargate; Battlestar Galactica; Doctor Who Classic|Classic Doctor Who; Tales from the Crypt; Alfred Hitchcock Presents; Pluto TV Sci-Fi; Alien Nation by DUST; Horror by ALTER;
    Teen Wolf; Charmed; Xena; Z Nation; Van Helsing; Ancient Aliens; The Curse of Oak Island; The UnXplained with William Shatner; Ghost Hunters`],
  ["True Crime", `
    Dateline 24/7; 48 Hours; ABC 20/20; Forensic Files; The First 48|The First 48 by A&E; COPS; Cold Case Files|Cold Case Files by A&E; Live PD Presents; Unsolved Mysteries; Court TV; Law & Crime; Oxygen True Crimes Archive|Oxygen True Crime Archives; Locked Up Abroad; To Catch a Smuggler; 60 Days In by A&E; FBI Files|The FBI Files; Pluto TV True Crime; I Survived…`],
  ["Reality and Games", `
    Survivor; The Amazing Race; Big Brother; America's Got Talent; American Ninja Warrior; Fear Factor|Fear Factor USA; Wipeout Xtra; Hell's Kitchen|Gordon Ramsay's Hell's Kitchen; Kitchen Nightmares; Bar Rescue; Pawn Stars; American Pickers by History; Storage Wars by A&E|Storage Wars: LA; Forged In Fire; Alone By History; Duck Dynasty; Swamp People; Mountain Men; Ice Road Truckers; Life Below Zero;
    Dog the Bounty Hunter; Jersey Shore; Teen Mom; The Hills/Laguna Beach; Love & Hip Hop; Dance Moms; Real Housewives Vault; Bravo Vault; E! Keeping Up; Project Runway; The Masked Singer; Ink Master; The Challenge; Cheaters; The Judge Judy Channel; Divorce Court; TMZ;
    Family Feud; The Price Is Right|Price is Right; Let's Make A Deal; Deal or No Deal|Deal or No Deal USA; Game Show Central; BUZZR`],
  ["Food, Home and Cars", `
    Best of Bobby Flay by Food Network; Chef vs Chef by Food Network; Iron Chef; Gordon Ramsay; America's Test Kitchen; Bon Appétit; Bizarre Foods with Andrew Zimmern; No Reservations; Tastemade; Jamie Oliver|The Jamie Oliver Channel; The Martha Stewart Channel; Chip & Jo: Feels Like Home by Magnolia Network; Property Brothers; This Old House; Tiny House Nation; PBS Antiques Roadshow; The Bob Ross Channel; BBC Travel; PBS Travel;
    Top Gear; Discovery Turbo TV; Hagerty; POWERNATION; Donut; Mecum TV; MeatEater; Outside TV; Field & Stream`],
  ["Nature, Science and History", `
    BBC Earth; Love Nature 4K|Love Nature; PBS Nature; WildEarth; The Incredible Dr. Pol; Dog Whisperer|Dog Whisperer with Cesar Millan; The Pet Collective|Pet Collective; MythBusters; Mark Rober TV; StarTalk; Space Live; Modern Marvels Presented by History|Modern Marvels by HISTORY; History 365; Military Heroes; Smithsonian Channel Selects; 60 Minutes; CNN Originals; Mayday: Air Disaster; Documentary+; VICE; MagellanTV Wildest`],
  ["Kids and Cartoons", `
    Nickelodeon Pluto TV|Nick Pluto TV; Nick Jr. Pluto TV; PBS Kids; Sesame Street; Sonic The Hedgehog; Pokémon; The LEGO Channel; Garfield and Friends|Garfield; Super Mario Brothers; Transformers; Power Rangers; iCarly TV; 90's Kids; Y2Kids TV; Peppa Pig; Barney and Friends; Teletubbies; Mister Rogers' Neighborhood; Mr. Bean Animated; Blippi; Barbie and Friends; Kids Movie Club; Yu-Gi-Oh; Naruto; One Piece; Sailor Moon; Hunter x Hunter; Crunchyroll`],
  ["Classic TV", `
    I Love Lucy; The Andy Griffith Show; The Dick Van Dyke Show; Beverly Hillbillies; Happy Days; Three's Company; The Brady Bunch; The Addams Family; Hogan's Heroes; The Love Boat; Little House on the Prairie; The Carol Burnett Show; Johnny Carson TV|The Johnny Carson Show; The Ed Sullivan Show; Gunsmoke; Bonanza; Rawhide; The Rifleman; Perry Mason; Matlock; Murder She Wrote; Diagnosis Murder; Mission Impossible; Dynasty`],
  ["Music", `
    Vevo Pop; Vevo Hip-Hop; Vevo R&B; Vevo Rock; Vevo Country; Vevo '80s; Vevo '90s; Vevo 2K; MTV Biggest Pop; MTV Spankin' New; Yo! MTV; Qello Concerts by Stingray|Qello Concerts; Stingray Classic Rock; Stingray Smooth Jazz; iHeartCountry Classics; Fireplace Vibes; Ocean Vibes; Rainy Day Vibes`],
];

/**
 * Cable channels from the USA TV Next add-on, which plays them; they lead their
 * group. Here only what it lacks is added: a schedule, `Name=guide id`.
 */
export const CABLE = {
  "Sports": "ESPN=ESPN.HD.us2; ESPN 2=ESPN2.HD.us2; FS1=FS1.HD.us2; NBA TV=NBA.TV.HD.us2; Big Ten Network=Big.Ten.Network.HD.us2; SEC Network=SEC.Network.HD.us2; YES Network=Yes.Network.us2; Golf Channel=Golf.Channel.HD.us2; NFL Network=NFL.Network.HD.us2; NFL RedZone=NFL.RedZone.HD.us2; MLB Network=MLB.Network.HD.us2; NHL Network=NHL.Network.HD.us2; FS2=FS2.HD.us2; ESPNews=ESPNEWS.HD.us2; Outdoor Channel=Outdoor.Channel.HD.us2",
  "News": "HLN=HLN.HD.us2; The Weather Channel=The.Weather.Channel.HD.us2; Fox News=Fox.News.Channel.HD.us2; MSNBC=MSNBC.HD.us2; CNBC=CNBC.HD.us2",
  "Movies": "HBO=HBO.East.us2; HBO 2=HBO2.HD.us2; Cinemax=Cinemax.HD.us2; Starz=Starz.HD.us2; Starz Comedy=Starz.Comedy.HD.us2; TCM=Turner.Classic.Movies.HD.us2; IFC=IFC.HD.us2",
  "Comedy": "TBS=TBS.HD.us2; Comedy Central=Comedy.Central.HD.us2; TruTV=truTV.HD.us2",
  "Drama": "TNT=TNT.HD.us2; USA Network=USA.Network.HD.us2; FX=FX.HD.us2; Paramount Network=Paramount.Network.HD.us2; Hallmark Channel=Hallmark.Channel.HD.us2; Hallmark Mystery=Hallmark.Mystery.HD.us2; Freeform=Freeform.HD.us2",
  "Sci-Fi and Horror": "SYFY=Syfy.HD.us2",
  "True Crime": "Investigation Discovery=Investigation.Discovery.HD.us2; Crime + Investigation=Crime.and.Investigation.Network.HD.us2",
  "Reality and Games": "Bravo=Bravo.HD.us2; TLC=TLC.HD.(US).us2; A&E=A.and.E.HD.East.us2; MTV=MTV.-.Music.Television.HD.us2; VH1=VH1.HD.us2; We TV=WE.tv.HD.us2; E! Entertainment Television=E!.Entertainment.Television.HD.us2; Vice TV=Vice.HD.us2; Game Show Network=Game.Show.Network.HD.us2",
  "Food, Home and Cars": "Food Network=Food.Network.HD.us2; HGTV=Home.and.Garden.Television.HD.us2; Cooking Channel=Cooking.Channel.HD.us2; Travel Channel=The.Travel.Channel.HD.us2; Destination America=Destination.America.HD.us2",
  "Nature, Science and History": "Discovery Channel=Discovery.Channel.HD.us2; Animal Planet=Animal.Planet.HD.us2; National Geographic=National.Geographic.HD.us2; Science Channel=Science.Channel.HD.us2; American Heroes Channel=American.Heroes.Channel.HD.us2",
  "Kids and Cartoons": "Disney Channel=Disney.Channel.HD.us2; Cartoon Network=Cartoon.Network.HD.us2; Boomerang=Boomerang.us2; Nicktoons=Nicktoons.us2; Nick Jr=Nick.Jr.HD.us2; Disney XD=Disney.XD.HD.us2; MeTV Toons=MeTV.Toons.us2",
  "Classic TV": "MeTV=MeTV.us2",
  "Music": "Fuse=Fuse.HD.us2; CMT=CMT.HD.us2; Revolt=Revolt.HD.us2",
};

/** A town's own news, which goes first among the news. Other towns' news is left out. */
export const TOWNS = {
  boston: "NBC Boston News; CBS News Boston; Boston 25",
  chicago: "ABC7 Chicago; NBC Chicago News; CBS News Chicago; FOX LOCAL Chicago",
  dallas: "WFAA; NBC Dallas Fort Worth News; CBS News Texas; FOX LOCAL Dallas-Fort Worth",
  denver: "9NEWS; KMGH Denver 7+ News; CBS News Colorado",
  losangeles: "ABC7 Los Angeles; NBC Los Angeles News; CBS News Los Angeles; FOX LOCAL Los Angeles",
  newyork: "ABC7 New York; NBC New York News; CBS News New York; News 12 New York; FOX LOCAL New York",
  philadelphia: "6abc Philadelphia; NBC Philadelphia News; CBS News Philadelphia; FOX LOCAL Philadelphia",
  phoenix: "12NEWS; ABC15 Arizona; Arizona's Family; FOX LOCAL Phoenix",
  portland: "KGW|KGW Portland 8; KATU2 News Portland; KPTV FOX 12 Oregon News",
  sanfrancisco: "ABC7 Bay Area; NBC Bay Area News; CBS News Bay Area; FOX LOCAL San Francisco",
  seattle: "KING 5|KING Seattle 5; KOMO News Seattle; KIRO Seattle; FOX LOCAL Seattle",
};
