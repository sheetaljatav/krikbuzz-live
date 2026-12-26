/**
 * The words the model may write, and the words fans ask with. A list of bad words only stops what somebody thought of.
 * A list of good ones also stops the rest: an unknown name in small letters, or a new way to claim something.
 */
const split = (s: string) => s.trim().split(/\s+/);

/** play -> plays, played, playing; drive -> drives, driving; cut -> cutting. */
const forms = (verb: string) => {
  const e = verb.endsWith("e"), y = /[^aeiou]y$/.test(verb), double = /^[^aeiou]*[aeiou][bdgmnpt]$/.test(verb) ? verb + verb.at(-1) : verb;
  const stem = e ? verb.slice(0, -1) : y ? verb : double;
  return [verb, y ? `${verb.slice(0, -1)}ies` : /(s|sh|ch|x|z)$/.test(verb) ? `${verb}es` : `${verb}s`, `${y ? `${verb.slice(0, -1)}i` : stem}ed`, `${stem}ing`];
};

const GRAMMAR = split(`a about above across after against all allowing along alongside although an and any are around as at away back be been before behind being below beneath
  between both but by can cannot could did do does down for from full had has have he her here him his how i if in inside into is it its itself just like ll me more much no not
  nothing of off on one onto or out outside over own past quite re right s so some such t than that the their them then there these they this those though through to together too
  toward towards under until up upon us ve very was way we well were what when where which while who will with within without would you your
  almost bit each either enough even every everything far fully gets getting going head here instead little look lot made making merely nearly next only other plus really rest simply
  something still straightaway thing things time towards truly whole`);

const DESCRIBING = split(`able accurate accurately additional aggressive agile aloft awkward beautiful beautifully big bold boldly brave bravely brilliant brilliantly brisk briskly calm calmly
  careful carefully classic classy clean cleanly clear clever cleverly close comfortable comfortably confident confidently controlled cool crisp crisply cross crucial cute dangerous
  deep deft deftly delicate delicately delicious delightful direct easily easy effective effectively efficient effortless effortlessly elegant elegantly emphatic emphatically excellent
  expert expertly exquisite extra fast fierce fiercely fine firm firmly flat flush full gentle gently glorious gloriously good graceful gracefully great happily happy handsome handsomely handy hard
  harmless harmlessly heavy hefty high huge important impressive impressively inviting key late lazy light little long loose lovely low massive maximum neat neatly nice nicely nimble
  perfect perfectly pinpoint placed plenty poor positive positively powerful powerfully precise precisely pure quick quickly quiet quietly racing rapid rapidly raw respectful
  respectfully safe safely sensational sensible sharp sharply short simple simply sleek slick slow slower slowly smart smartly smooth smoothly soft softly solid solidly sound
  splendid splendidly square squarely steady steadily steep straight straightforward strong strongly stunning stylish stylishly superb superbly sweet sweetly swift swiftly tame tempting
  terrific thick thin thunderous tidily tidy tight tightly tough towering tricky unplayable vicious watchful watchfully wayward wicked wide wild wildly wonderful wonderfully wristy`);

const VERBS = split(`add allow angle arrive attack await bang beat blast blaze block blow bounce bowl bring brush bump call carry catch charge check chip clear clip clobber collect
  come concede connect crack crash cream creep crunch cut dab dance dart deal defend deflect deliver deny dig depart direct dismiss dispatch drag drift drill drive drop earn ease edge end
  evade execute express extend face fend fetch find fire flash flat-bat flay flick flight float flow fly follow force gather get give glance glide go grab grip guide hammer hand handle
  help hit hoist hold hurl hurry invite jab keep kick knock land lash launch lean leap leave let lift loft look loop make manage manufacture meet miss mistime move muscle nail negotiate
  nick nudge offer open pad pass paddle pick pierce pin pitch place plant play plop plunder poke pop pounce power press probe produce pull pummel punch punish push put race ramp rattle
  reach reap react resist respond result return reverse ricochet rifle rip roll rock run rush sail scamper scoop scuttle secure see seek send serve shape shoot show shuffle signal score claim
  skew ski skid skip slam slant slap slash slice slide sling slip slog slot smack smash smite smother sneak spear speed spill spin split spray spread squeeze stab stay steal steer step
  stick stifle stop strangle stray stretch strike stroke struggle stump sweep swat swing swipe swivel take tap target tempt thrash thread throw thud thump thunder thwack tickle tie time
  toss trap travel trickle try tuck turn unfurl unleash use wait waft walk wallop watch welcome whip whistle work wrap yield york zip`).flatMap(forms);

const IRREGULAR = split(`beaten blown bought bowled brought bye byes came caught dealt dealer driven drove fed fell felt flew flown found gave given goes gone got held hit hurled kept
  knew laid leant left leg legs legbye legbyes let lost made met put ran rode sent shot slid slung sped sprang spun stole stolen strode struck stuck swept swum swung taken thrown thrust
  took went won woven dug signalled signalling travelled travelling`);

const CRICKET = split(`air angle arc arm attempt ball balls bails bat bats batter batters block body boom boundaries boundary bounce bowler bowlers bowling box carpet catch class
  contact control corner couple cover covers cow crease cricket damage defence defense deliveries delivery direction dismissal dot drama drive effort end ends eye face fence field fielder
  fielders fielding finish flick flight foot footwork force four fours front gap gaps glove gloves grass ground guard hands head hit hop hook infield inswinger keeper leg length lbw line
  lofted man mid midfield midwicket mind misses momentum number nut off offcutter offside onside outfield outswinger pace pad pads pair partner patience peach pitch place point pop power
  pressure pull push ramp range region release response reward rhythm rocket room rope ropes run runs score seam shot shots shoulder side signature single singles six sixes skill slip slog
  slogs space spell spin spot square stance start straight stroke strokes stump stumps style surface sweep swing technique territory thigh third three timing toe top touch track
  trajectory trouble turn two umpire variation wicket wickets wicketkeeper width wide wides wrist wrists yorker yorkers free freebie noball five seven zone maximums finds behind`);

const EXCLAIM = split(`ah boom crack oh ooh ouch wow yes bang beauty magic magnificent marvellous majestic outstanding fantastic incredible exciting excitement brute gem gorgeous whack`);

/** For one ball. Counting words are here only where the ball itself can prove them; other checks see to that. */
export const COMMENTARY_WORDS = new Set([...GRAMMAR, ...DESCRIBING, ...VERBS, ...IRREGULAR, ...CRICKET, ...EXCLAIM]);

/** For an innings summary, which speaks of an innings and not of one ball. */
export const SUMMARY_WORDS = new Set([...COMMENTARY_WORDS, ...split(`account achieve acceleration ahead aided amassed amid amidst anchor anchored anchoring approach assault assisted
  backbone balance balanced base batting battle battled battling blistering bolstered boost boosted boosting bounds brought build building built burst capped capping careful centre close closed closing
  challenge challenging change changed charge chase chased chasing chipped collective combined commanding competitive composed concluded conclusion consistent contained containing
  contest contested contribute contributed contributing contribution contributions costly crafted crucially damaging decisive defended defending defined delivering destructive despite
  determined dictated disciplined display displayed dominant dominated dominating drove dynamic early economical emerged encounter energy enjoyed ensured entertaining entire established
  establishing exceptional expensive explosive fall featured featuring fell fighting figures finished fireworks flourish flowing foundation frequent frenetic fuelled gave generated
  giving grit guided headline headlined heavily highlight highlighted highlights hitting hurt impact included including influential innings innings' inspired intent invaluable
  kept knock lead leader leading led lit main major mark marked match memorable middle mood near notable notably order overall paced pacing partnership pave paved pegged
  performance performances performed picked pivotal platform played polished posted posting pressing progress prominently proved proving provide provided providing pursuit quality
  quickfire reached recorded remained remarkable resilient restrained restrict restricted restricting result resulted rich robust sealed seal scored scorer scoring secured securing
  serious set setting shaped shining shone show showed showcased side significant significantly soared solidified spearheaded sparked spree stabilised stabilized standout
  star starred steadied steered stood stop stopped strengthened strengthening support supported supporting supportive surge sustained swung tally target team tempo tempered thriller
  thrilling throughout tone topped total totalled toll underpinned useful valuable vital victories victorious victory vibrant winning win wins winner work yielded`)]);

/** Words of English and Hinglish questions, and of Devanagari ones. Used to tell a name nobody knows from an ordinary word. */
const ASKING = new Set([...COMMENTARY_WORDS, ...SUMMARY_WORDS, ...split(`actually also always among anybody anyone anything average averages bhai bhaiya bro captain century centuries
  chance come compare could crowd currently dear detail details difference dude each else even ever every everybody everyone everything exactly fan fans fifties fifty friend going guys
  half hello hey hi hundred hundreds hundredth info information kindly know known let long lot lots many maximum maybe mean might milestone minimum minute mom moment mvp name named
  names never nobody none nrr number numbers ok okay once only opener openers opponent opponents opposition other others pair people percent percentage performer person plz pls potm
  powerplay predict probably quickest rain really really said same say should since sir slowest somebody someone something somewhere soon squad stat statistics stats status still
  story sub summary sure tail thanks think three till time times today tomorrow tonight toss update usually venue want weather whichever whoever whole whom whose why worth yaar
  yesterday yet
  aaj aap aapka ab abhi abtak accha achha acha aage agla agle agar aisa aise andar apna apne aur baad badhiya bahut bana banaa banae banane banaya banaye bande banda baki batao bataiye
  batado bata batsmen ballebaaz ballebaz bekar bhi bhot chahiye chakka chakke chalo chauka chauke chhakka chhakke chhake choka choke diya diye do dono dusra dusre dusri doosra doosre
  doosri ek fir gaya gaye gayi gend gendbaaz gendbaz gendein gira gire giraya giraye ha haan hai hain haa hara hare hi ho hoga hogi hona hua hue hui inka is iska iske iski isme itna
  jeet jeeta jeete jeetega jita jyada jyaada jaada ka kab kaha kahan kaise kaisa kam kar kare karne karo kaun kaunsa kaunsi kaunse ke khatam khel khela khele khelne khiladi khilaf ki
  kin kinhone kis kisi kiska kiske kiski kisko kisne kitna kitne kitni ko koi kon konsa konse kul kuch kya kyu kyun lagaya lagaye lagayi li liya liye log lutaye mara maara mare maare
  maar match mein mera mere mujhe na nahi nahin naam ne ny ongoing paas pahla pahle pahli par pehla pehle pehli phir pichla pichle pichli pura pure puri raha rahe rahi rha rhe rhi
  sab sabse sabhi sahi sakta se sirf ta tak tha thi the thoda to tod toh total ulta unka unke unki unhone us uska uske uski usne vikat vo wala wale wali wo woh wicketkeeper ya
  yaha yahan ye yeh zyada zyaada zada jada`),
...split(`अंतर अब अभी अच्छा आउट आखिरी आज और इस इसका इसके इन उस उसका उसने एक ओवर कब कम कर करके कहां का कितना कितनी कितने कि किस किसका किसकी किसके किसको किसने की के को कोई कौन कौनसा कौनसे क्या क्यों
  खिलाड़ी खेल गए गया गेंद गेंदबाज गेंदबाज़ चल चौका चौके छक्का छक्के जीत जीता जीतेगा ज्यादा ज़्यादा टारगेट टीम टॉप तक था थी थे दिए दिया दूसरा दूसरी दूसरे दो दोनों ने पर पहला पहली पहले पारी पिछला पिछली पिछले बताओ
  बल्लेबाज बल्लेबाज़ बनाए बनाया बनाये बने बाद बॉल बॉलर बैटर भाई भी मारा मारे में मैच यह या ये रन रनरेट रहा रही रहे रेट लक्ष्य लगाए लिए लिया लिये वह विकेट वो सब सबसे स्कोर स्कोरर से हुआ हुए हुई है हैं हो
  मुंबई चेन्नई दिल्ली कोलकाता मरीनर्स साइक्लोन्स ड्रिफ्टर्स कॉमेट्स`)].map(plain));

function plain(w: string) { return w.toLowerCase().normalize("NFKD").replace(/\u093c/g, ""); }

/** One letter wrong, missing or extra, in a word of five letters or more that starts the same. */
function nearly(a: string, b: string): boolean {
  if (a.length < 5 || b.length < 5 || a[0] !== b[0] || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, x = a.length - 1, y = b.length - 1;
  while (i < a.length && a[i] === b[i]) i++;
  while (x > i && y > i && a[x] === b[y]) { x--; y--; }
  return x - i <= 0 && y - i <= 0;
}

/** Whether a fan's word is an ordinary one or belongs to this match, small typing mistakes included. */
export function familiar(word: string, matchWords: Iterable<string>): boolean {
  const w = plain(word);
  if (ASKING.has(w)) return true;
  for (const m of matchWords) if (m === w || nearly(m, w)) return true;
  for (const v of ASKING) if (nearly(v, w)) return true;
  return false;
}
