//! Picks the dictionary sense that fits a word in its sentence, without a network or a model.
//!
//! The part of speech comes from the neighbouring words, the dictionary form from
//! `forms.tsv`, and common words with several meanings from the cues in `senses.tsv`.

use std::collections::{HashMap, HashSet};

const FORMS_TSV: &str = include_str!("../assets/data/forms.tsv");
const SENSES_TSV: &str = include_str!("../assets/data/senses.tsv");

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Pos {
    Noun,
    Verb,
    Adjective,
    Adverb,
    Preposition,
    Other,
}

use Pos::{Adjective, Adverb, Noun, Other, Preposition, Verb};

struct Curated {
    pos: Pos,
    gloss: &'static str,
    cues: Vec<&'static str>,
}

/// One dictionary clause, such as `vt. 离开, 剩下`.
struct Clause {
    pos: Option<Pos>,
    transitive: Option<bool>,
    glosses: Vec<String>,
}

pub struct Glosser {
    forms: HashMap<&'static str, Vec<(&'static str, &'static str)>>,
    senses: HashMap<&'static str, Vec<Curated>>,
}

type Dictionary = HashMap<String, String>;

fn is_one_of(list: &str, word: &str) -> bool {
    !word.is_empty() && list.split(' ').any(|item| item == word)
}

const DETERMINERS: &str = "a an the my your his her its our their this that these those some any no every each another whose either neither";
const COUNTS: &str =
    "two three four five six seven eight nine ten many few several both all more most such";
const SUBJECTS: &str = "i you he she it we they who";
const OBJECTS: &str = "me him her it us them himself herself itself themselves myself yourself";
const MODALS: &str = "can could will would shall should may might must do does did don't doesn't didn't can't cannot couldn't won't wouldn't shouldn't mustn't let's please";
const BE: &str = "is are was were be been being am isn't aren't wasn't weren't it's he's she's they're we're i'm";
const LINKING: &str = "feel feels felt seem seems seemed become becomes became look looks looked stay stayed remain remained";
const HAVE: &str = "have has had having haven't hasn't hadn't";
const DEGREE: &str = "very so too quite rather really extremely more most less as enough";
const PREPOSITIONS: &str = "of in on at by for from with about into onto over under through across along around behind before after between near inside outside above below against during without within toward towards up down off out until beside beyond among";
const JOINERS: &str =
    "and or but because when while if although though since that which where than as then so";

/// Closed-class words never act as the noun or verb next to the word being tagged.
fn is_function_word(word: &str) -> bool {
    [
        DETERMINERS,
        COUNTS,
        SUBJECTS,
        OBJECTS,
        MODALS,
        BE,
        HAVE,
        DEGREE,
        PREPOSITIONS,
        JOINERS,
        "to not there here",
    ]
    .iter()
    .any(|list| is_one_of(list, word))
}

/// Words such as "either" and "each", which a translation often merges into the next word.
pub fn is_determiner(word: &str) -> bool {
    is_one_of(DETERMINERS, word) || is_one_of(COUNTS, word)
}

fn is_word(token: &str) -> bool {
    token.starts_with(|ch: char| ch.is_ascii_alphabetic())
}

fn is_cjk(ch: char) -> bool {
    ('\u{3400}'..='\u{9fff}').contains(&ch)
}

fn parse_pos(tag: &str) -> Option<(Pos, Option<bool>)> {
    Some(match tag {
        "n" | "pl" => (Noun, None),
        "v" | "aux" => (Verb, None),
        "vt" => (Verb, Some(true)),
        "vi" => (Verb, Some(false)),
        "a" | "adj" => (Adjective, None),
        "ad" | "adv" => (Adverb, None),
        "prep" => (Preposition, None),
        "conj" | "pron" | "num" | "art" | "interj" | "int" | "abbr" => (Other, None),
        _ => return None,
    })
}

/// Removes `(…)` and `[…]` with their content, so a comma inside cannot split a gloss.
fn without_brackets(text: &str) -> String {
    let mut depth = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        match ch {
            '(' | '（' | '[' | '【' => depth += 1,
            ')' | '）' | ']' | '】' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn parse_clauses(text: &str) -> Vec<Clause> {
    let text = without_brackets(&text.replace("\\n", "；"));
    let mut clauses: Vec<Clause> = Vec::new();
    for raw in text.split([';', '；', '\n']) {
        let mut body = raw.trim();
        // A note such as "sit的过去式" describes the form, not the meaning.
        if ["过去式", "过去分词", "现在分词", "第三人称", "复数"]
            .iter()
            .any(|note| body.contains(note))
        {
            continue;
        }
        let mut pos = None;
        let mut transitive = None;
        while let Some((tag, rest)) = body.split_once('.') {
            let Some((found, object)) = parse_pos(tag.trim()) else {
                break;
            };
            pos = Some(found);
            transitive = object;
            body = rest.trim();
        }
        // An untagged clause continues the one before it.
        if pos.is_none() {
            pos = clauses.last().and_then(|clause| clause.pos);
        }
        let glosses: Vec<String> = body
            .split([',', '，', '、'])
            .map(|piece| {
                piece
                    .chars()
                    .filter(|ch| !ch.is_whitespace())
                    .collect::<String>()
            })
            .filter(|piece| piece.chars().any(is_cjk) && piece.chars().count() <= 10)
            .collect();
        if !glosses.is_empty() {
            clauses.push(Clause {
                pos,
                transitive,
                glosses,
            });
        }
    }
    clauses
}

/// The sentence around one word, as lower-case tokens.
struct Context<'a> {
    words: &'a [String],
    index: usize,
}

impl Context<'_> {
    /// The neighbour `offset` words away, or "" across punctuation.
    fn at(&self, offset: isize) -> &str {
        let step = offset.signum();
        let mut position = self.index as isize;
        let mut remaining = offset.abs();
        while remaining > 0 {
            position += step;
            let Some(token) = usize::try_from(position)
                .ok()
                .and_then(|position| self.words.get(position))
            else {
                return "";
            };
            if token.trim().is_empty() {
                continue;
            }
            if !is_word(token) && !token.starts_with(|ch: char| ch.is_ascii_digit()) {
                return "";
            }
            remaining -= 1;
        }
        &self.words[position as usize]
    }

    fn sentence(&self) -> &[String] {
        &self.words[sentence_range(self.words, self.index)]
    }
}

fn ends_sentence(words: &[String], position: usize) -> bool {
    if !words[position].contains(['.', '!', '?']) {
        return false;
    }
    let previous = position
        .checked_sub(1)
        .map_or("", |previous| words[previous].as_str());
    let title = is_one_of("mr mrs ms dr st prof jr sr no vs etc", previous);
    let initial = previous.len() == 1 && is_word(previous) && previous != "i";
    let number = words
        .get(position + 1)
        .is_some_and(|next| next.starts_with(|ch: char| ch.is_ascii_digit()));
    words[position] != "." || !(title || initial || number)
}

/// The tokens of the sentence around `index`, with its closing mark.
pub fn sentence_range(words: &[String], index: usize) -> std::ops::Range<usize> {
    let start = (0..index)
        .rev()
        .find(|position| ends_sentence(words, *position))
        .map_or(0, |position| position + 1);
    let end = (index..words.len())
        .find(|position| ends_sentence(words, *position))
        .map_or(words.len(), |position| position + 1);
    start..end
}

/// Tokens of a paragraph in the form [`Glosser::gloss`] compares.
pub fn lower(tokens: &[String]) -> Vec<String> {
    tokens
        .iter()
        .map(|token| token.replace('’', "'").to_ascii_lowercase())
        .collect()
}

impl Glosser {
    /// Whether the word is an inflection of another word or has hand-checked meanings.
    pub fn is_ambiguous(&self, word: &str) -> bool {
        self.forms.contains_key(word) || self.senses.contains_key(word)
    }

    pub fn load() -> Self {
        let mut forms: HashMap<_, Vec<_>> = HashMap::with_capacity(40_000);
        for line in FORMS_TSV.lines() {
            let Some((form, lemmas)) = line.split_once('\t') else {
                continue;
            };
            forms.insert(
                form,
                lemmas
                    .split(' ')
                    .filter_map(|item| item.split_once(':'))
                    .collect(),
            );
        }
        let mut senses: HashMap<_, Vec<_>> = HashMap::new();
        for line in SENSES_TSV.lines().filter(|line| !line.starts_with('#')) {
            let mut fields = line.split('\t');
            let (Some(word), Some(tag), Some(gloss)) =
                (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            let Some((pos, _)) = parse_pos(tag) else {
                continue;
            };
            let cues = fields.next().unwrap_or("").split_whitespace().collect();
            senses
                .entry(word)
                .or_insert_with(Vec::new)
                .push(Curated { pos, gloss, cues });
        }
        Self { forms, senses }
    }

    /// Dictionary forms of `word` with the inflections that lead to them, itself included.
    fn lemmas<'a>(&self, word: &'a str) -> Vec<(&'a str, &'static str)>
    where
        'static: 'a,
    {
        let mut out: Vec<(&'a str, &'static str)> = vec![(word, "")];
        if let Some(found) = self.forms.get(word) {
            out.extend(found.iter().map(|(lemma, kinds)| (*lemma, *kinds)));
        }
        out
    }

    fn clauses(&self, dictionary: &Dictionary, lemma: &str) -> Vec<Clause> {
        dictionary
            .get(lemma)
            .map(|text| parse_clauses(text))
            .unwrap_or_default()
    }

    /// Every dictionary entry behind `word`, one per line, base forms first.
    pub fn entries(&self, dictionary: &Dictionary, word: &str) -> String {
        let word = word.replace('’', "'").to_ascii_lowercase();
        let bare = word.strip_suffix("'s").unwrap_or(&word);
        let mut lemmas = self.lemmas(bare);
        lemmas.rotate_left(1);
        let entries: Vec<String> = lemmas
            .iter()
            .filter_map(|(lemma, _)| {
                let text = dictionary.get(*lemma)?.replace("\\n", "；");
                Some(if lemmas.len() > 1 {
                    format!("{lemma}  {text}")
                } else {
                    text
                })
            })
            .collect();
        entries.join("\n")
    }

    /// Parts of speech a neighbouring word can have, judged by the dictionary alone.
    fn can_be(&self, dictionary: &Dictionary, word: &str, wanted: Pos) -> bool {
        !word.is_empty()
            && !is_function_word(word)
            && self.lemmas(word).iter().any(|(lemma, kinds)| {
                (kinds.is_empty() || allowed(kinds).contains(&wanted))
                    && self
                        .clauses(dictionary, lemma)
                        .iter()
                        .any(|clause| clause.pos == Some(wanted))
            })
    }

    fn score(&self, dictionary: &Dictionary, context: &Context, pos: Pos) -> f32 {
        let (previous, next) = (context.at(-1), context.at(1));
        let before = context.at(-2);
        let next_is_object = is_one_of(DETERMINERS, next) || is_one_of(OBJECTS, next);
        let next_is_noun = self.can_be(dictionary, next, Noun);
        let next_ends_phrase = next.is_empty()
            || is_one_of(PREPOSITIONS, next)
            || is_one_of(BE, next)
            || is_one_of(MODALS, next)
            || is_one_of(HAVE, next)
            || is_one_of(JOINERS, next);
        let determined = is_one_of(DETERMINERS, previous) || previous.ends_with("'s");
        let mut score = 0.0;
        let mut add = |applies: bool, value: f32| {
            if applies {
                score += value;
            }
        };
        match pos {
            Noun => {
                add(determined, 3.0);
                add(determined && next_ends_phrase, 1.5);
                add(determined && next_is_noun, -1.0);
                add(is_one_of(COUNTS, previous), 2.5);
                add(is_one_of(PREPOSITIONS, previous), 2.5);
                add(
                    is_one_of(SUBJECTS, previous) || is_one_of(MODALS, previous),
                    -4.0,
                );
                add(is_one_of(DEGREE, previous), -2.0);
                add(is_one_of(BE, previous), -1.0);
                add(
                    self.can_be(dictionary, previous, Adjective) && next_ends_phrase,
                    2.0,
                );
                add(previous.is_empty() && next_is_object, -2.0);
                add(next_is_object, -1.5);
            }
            Verb => {
                add(determined, -4.0);
                add(is_one_of(MODALS, previous) || previous == "not", 4.0);
                // "to park the car" is a verb, "to school" and "to the park" are not.
                add(previous == "to", 3.0);
                add(is_one_of(SUBJECTS, previous), 4.0);
                add(is_one_of(MODALS, before) && !determined, 1.0);
                add(is_one_of(PREPOSITIONS, previous), -3.0);
                add(is_one_of(DEGREE, previous), -2.0);
                add(next_is_object, 2.0);
                add(previous.is_empty() && next_is_object, 2.0);
                add(
                    self.can_be(dictionary, previous, Noun) && !determined,
                    if is_one_of(PREPOSITIONS, next) || next_is_object || next.is_empty() {
                        2.0
                    } else {
                        1.0
                    },
                );
                add(previous == "and" && !next_ends_phrase, 0.5);
            }
            Adjective => {
                add(determined && next_is_noun, 3.0);
                add(determined && next_ends_phrase, -2.0);
                add(is_one_of(BE, previous) || is_one_of(LINKING, previous), 3.0);
                add(is_one_of(DEGREE, previous), 3.0);
                add(is_one_of(BE, before) && is_one_of(DEGREE, previous), 1.0);
                add(
                    is_one_of(SUBJECTS, previous) || is_one_of(MODALS, previous),
                    -3.0,
                );
                add(is_one_of(PREPOSITIONS, previous) && !next_is_noun, -2.0);
                add(next_is_object, -2.0);
                add(next == "and" && is_one_of(BE, previous), 1.0);
            }
            Adverb => {
                add(determined, -3.0);
                add(self.can_be(dictionary, previous, Verb), 1.5);
                add(next.is_empty(), 0.5);
                add(next_is_object, -1.0);
            }
            Preposition => {
                add(next_is_object, 3.0);
                add(next_is_noun, 1.0);
                add(next.is_empty(), -3.0);
                add(determined, -4.0);
            }
            Other => add(true, -0.5),
        }
        score
    }

    /// The gloss of `words[index]` in this paragraph (see [`lower`]), or `None` when the dictionary has none.
    pub fn gloss(&self, dictionary: &Dictionary, words: &[String], index: usize) -> Option<String> {
        let context = Context { words, index };
        let word = words[index].as_str();
        let bare = word.strip_suffix("'s").unwrap_or(word);
        let next = context.at(1);
        let has_object = is_one_of(DETERMINERS, next)
            || is_one_of(OBJECTS, next)
            || self.can_be(dictionary, next, Noun);
        let sentence: HashSet<&str> = context
            .sentence()
            .iter()
            .filter(|item| item.as_str() != word && is_word(item))
            .flat_map(|item| self.lemmas(item))
            .map(|(lemma, _)| lemma)
            .collect();

        let mut scores: HashMap<Pos, f32> = HashMap::new();
        let mut best: Option<(f32, String)> = None;
        for (lemma, kinds) in self.lemmas(bare) {
            let clauses = self.clauses(dictionary, lemma);
            let parts = allowed(kinds);
            let mut seen = Vec::new();
            for (order, clause) in clauses.iter().enumerate() {
                let pos = clause.pos.unwrap_or(Other);
                if !parts.is_empty() && !parts.contains(&pos) {
                    continue;
                }
                let mut score = *scores
                    .entry(pos)
                    .or_insert_with(|| self.score(dictionary, &context, pos));
                // Dictionaries list the usual part of speech first.
                score -= 0.3 * order as f32;
                // A true inflection beats an unrelated headword with the same spelling (sat, saw).
                if !kinds.is_empty() {
                    score += if kinds.contains(['p', 'd']) { 2.5 } else { 1.0 };
                }
                if let Some(transitive) = clause.transitive {
                    score += if transitive == has_object { 0.4 } else { 0.0 };
                }
                let first_of_pos = !seen.contains(&pos);
                seen.push(pos);
                let curated = first_of_pos
                    .then(|| self.curated(lemma, pos, &context, &sentence))
                    .flatten();
                let (gloss, bonus) = match curated {
                    Some((gloss, cued)) => (gloss.to_string(), if cued { 1.5 } else { 0.5 }),
                    None => (clause.glosses[0].clone(), 0.0),
                };
                score += bonus;
                if best.as_ref().is_none_or(|(top, _)| score > *top) {
                    best = Some((score, gloss));
                }
            }
        }
        best.map(|(_, gloss)| gloss)
    }

    /// A hand-checked gloss for this part of speech, and whether the sentence contains its cue.
    fn curated(
        &self,
        lemma: &str,
        pos: Pos,
        context: &Context,
        sentence: &HashSet<&str>,
    ) -> Option<(&'static str, bool)> {
        let rows = self.senses.get(lemma)?;
        let matching = |cue: &str| match cue.as_bytes()[0] {
            b'>' => context.at(1) == &cue[1..],
            b'<' => context.at(-1) == &cue[1..],
            _ => sentence.contains(cue),
        };
        let mut default = None;
        let mut best: Option<(usize, &'static str)> = None;
        for row in rows.iter().filter(|row| row.pos == pos) {
            if row.cues.is_empty() {
                default = default.or(Some(row.gloss));
                continue;
            }
            let hits = row.cues.iter().filter(|cue| matching(cue)).count();
            if hits > best.map_or(0, |(top, _)| top) {
                best = Some((hits, row.gloss));
            }
        }
        best.map(|(_, gloss)| (gloss, true))
            .or(default.map(|gloss| (gloss, false)))
    }
}

/// Parts of speech an inflected form can have. Empty means no restriction.
fn allowed(kinds: &str) -> Vec<Pos> {
    let mut out = Vec::new();
    for kind in kinds.chars() {
        match kind {
            's' => out.push(Noun),
            'r' | 't' => out.extend([Adjective, Adverb]),
            _ => out.push(Verb),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brackets_never_break_a_gloss() {
        let clauses = parse_clauses("a. (两者之中)任一的, (两者之中)各一的；pron. (两者之中)任一");
        assert_eq!(clauses[0].glosses, ["任一的", "各一的"]);
        assert_eq!(clauses[1].pos, Some(Other));
    }

    #[test]
    fn inflection_notes_are_not_meanings() {
        let clauses = parse_clauses("n. 饱和度；sit的过去式和过去分词");
        assert_eq!(clauses.len(), 1);
    }

    #[test]
    fn sentences_keep_titles_and_numbers_together() {
        let split = |text: &str| -> Vec<String> {
            text.split_inclusive(|ch: char| !ch.is_ascii_alphanumeric())
                .flat_map(|part| {
                    let (word, mark) = part.split_at(part.len() - 1);
                    [word.to_string(), mark.to_string()]
                })
                .filter(|part| !part.is_empty())
                .collect()
        };
        let words = split("mr. lee paid 3.5 pounds. he left! why? ");
        let first = &words[sentence_range(&words, 0)];
        assert_eq!(first.concat(), "mr. lee paid 3.5 pounds.");
        let last = words.iter().position(|word| word == "left").unwrap();
        assert_eq!(words[sentence_range(&words, last)].concat(), " he left!");
    }

    #[test]
    fn curated_senses_are_well_formed() {
        let glosser = Glosser::load();
        for line in SENSES_TSV
            .lines()
            .filter(|line| !line.starts_with('#') && !line.is_empty())
        {
            let fields: Vec<_> = line.split('\t').collect();
            assert!((3..=4).contains(&fields.len()), "{line}");
            assert!(parse_pos(fields[1]).is_some(), "{line}");
            assert!(fields[2].chars().any(is_cjk), "{line}");
        }
        assert_eq!(glosser.lemmas("sat")[1].0, "sit");
    }
}
