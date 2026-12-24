//! What an agent asks, and the keys that answer it in its own prompt.

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_QUESTIONS: usize = 4;
/// One more option than this would need a two-digit number, which the prompt cannot take.
const MAX_OPTIONS: usize = 8;
const MAX_TEXT: usize = 1_000;
const MAX_LABEL: usize = 300;
/// The longest answer you can type for one question.
pub const MAX_ANSWER: usize = 4_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Question {
    pub text: String,
    #[serde(default)]
    pub header: String,
    #[serde(default)]
    pub options: Vec<Choice>,
    /// More than one option may be picked.
    #[serde(default)]
    pub multi: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub label: String,
    #[serde(default)]
    pub description: String,
}

/// The answer to one question: options by position, and words of your own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    #[serde(default)]
    pub choices: Vec<usize>,
    #[serde(default)]
    pub text: String,
}

/// One step of typing an answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Key {
    Press(String),
    Paste(String),
}

fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

/// The questions in Claude's AskUserQuestion input. Empty when any part is not understood, so
/// an answer is never typed into a prompt that differs from what was shown.
pub fn read_questions(input: &Value) -> Vec<Question> {
    let Some(list) = input.get("questions").and_then(Value::as_array) else {
        return Vec::new();
    };
    if list.len() > MAX_QUESTIONS {
        return Vec::new();
    }
    let text = |v: &Value, key: &str, max: usize| {
        cut(v.get(key).and_then(Value::as_str).unwrap_or(""), max)
    };
    let read = |q: &Value| -> Option<Question> {
        let options = q.get("options")?.as_array()?;
        if options.is_empty() || options.len() > MAX_OPTIONS {
            return None;
        }
        let question = Question {
            text: text(q, "question", MAX_TEXT),
            header: text(q, "header", 80),
            options: options
                .iter()
                .map(|o| Choice {
                    label: text(o, "label", MAX_LABEL),
                    description: text(o, "description", MAX_TEXT),
                })
                .collect(),
            multi: q.get("multiSelect").and_then(Value::as_bool) == Some(true),
        };
        let usable =
            !question.text.is_empty() && question.options.iter().all(|o| !o.label.is_empty());
        usable.then_some(question)
    };
    list.iter()
        .map(read)
        .collect::<Option<Vec<_>>>()
        .unwrap_or_default()
}

/// The keys that answer every question in Claude's prompt, or why the answers do not fit.
pub fn answer_keys(questions: &[Question], answers: &[Answer]) -> Result<Vec<Key>, String> {
    if questions.is_empty() {
        return Err("This question can only be answered in its session.".into());
    }
    if questions.len() != answers.len() {
        return Err(format!("Answer all {} questions.", questions.len()));
    }
    let press = |s: &str| Key::Press(s.to_string());
    let digit = |i: usize| Key::Press((i + 1).to_string());
    let alone = questions.len() == 1;
    let mut keys = Vec::new();
    for (q, a) in questions.iter().zip(answers) {
        // The prompt reads escapes as keys, and a line break must not send early.
        let words: String = a
            .text
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        let words = words.trim();
        if words.chars().count() > MAX_ANSWER {
            return Err(format!("Keep each answer under {MAX_ANSWER} characters."));
        }
        let mut picks = a.choices.clone();
        picks.sort_unstable();
        picks.dedup();
        if picks.iter().any(|i| *i >= q.options.len()) {
            return Err("That option is not in the question.".into());
        }
        if picks.is_empty() && words.is_empty() {
            return Err(format!("Answer “{}”.", cut(&q.text, 80)));
        }
        if !q.multi && picks.len() + usize::from(!words.is_empty()) > 1 {
            return Err(format!("Pick one answer to “{}”.", cut(&q.text, 80)));
        }
        keys.extend(picks.iter().map(|i| digit(*i)));
        if !words.is_empty() {
            // The row after the options takes words.
            keys.push(digit(q.options.len()));
            keys.push(Key::Paste(words.to_string()));
            keys.push(press("\r"));
            if q.multi {
                keys.push(press("\r"));
            }
        } else if q.multi {
            keys.push(press("\x1b[C"));
            if alone {
                keys.push(press("\r"));
            }
        }
    }
    if !alone {
        // The last page lists the answers; its first row submits them.
        keys.push(press("1"));
    }
    Ok(keys)
}

/// Read plain words as answers, one per question: an option's label picks it, several labels
/// with commas pick several where that is allowed, and anything else is an answer in words.
pub fn answers_from_words(questions: &[Question], words: &[String]) -> Vec<Answer> {
    let find = |q: &Question, s: &str| {
        q.options
            .iter()
            .position(|o| o.label.trim().eq_ignore_ascii_case(s.trim()))
    };
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let picks = questions.get(i).and_then(|q| match find(q, w) {
                Some(one) => Some(vec![one]),
                None if q.multi => w.split(',').map(|part| find(q, part)).collect(),
                None => None,
            });
            match picks {
                Some(choices) => Answer {
                    choices,
                    text: String::new(),
                },
                None => Answer {
                    choices: Vec::new(),
                    text: w.clone(),
                },
            }
        })
        .collect()
}

/// The questions and their options as text, for the lead.
pub fn questions_text(questions: &[Question]) -> String {
    let mut out = String::new();
    for (i, q) in questions.iter().enumerate() {
        out.push_str(&format!(
            "{}. {}{}\n",
            i + 1,
            q.text,
            if q.multi {
                " (several may be picked)"
            } else {
                ""
            }
        ));
        for o in &q.options {
            out.push_str(&format!("   - {}", o.label));
            if !o.description.is_empty() && o.description != o.label {
                out.push_str(&format!(": {}", o.description));
            }
            out.push('\n');
        }
    }
    out.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn q(multi: bool) -> Question {
        Question {
            text: "Which?".into(),
            header: String::new(),
            options: ["Red", "Green", "Blue"]
                .iter()
                .map(|l| Choice {
                    label: (*l).into(),
                    description: String::new(),
                })
                .collect(),
            multi,
        }
    }
    fn a(choices: &[usize], text: &str) -> Answer {
        Answer {
            choices: choices.to_vec(),
            text: text.into(),
        }
    }
    fn typed(keys: Vec<Key>) -> String {
        keys.into_iter()
            .map(|k| match k {
                Key::Press(p) => p.replace('\r', "⏎").replace("\x1b[C", "→"),
                Key::Paste(t) => format!("[{t}]"),
            })
            .collect()
    }

    // Each of these was tried against Claude Code 2.1.358.
    #[test]
    fn keys_for_every_shape_of_question() {
        let one = |multi, ans| typed(answer_keys(&[q(multi)], &[ans]).unwrap());
        assert_eq!(one(false, a(&[1], "")), "2");
        assert_eq!(one(false, a(&[], "Purple")), "4[Purple]⏎");
        assert_eq!(one(true, a(&[2, 0], "")), "13→⏎");
        assert_eq!(one(true, a(&[1], "Huge")), "24[Huge]⏎⏎");
        let two = |x, y| typed(answer_keys(&[q(false), q(true)], &[x, y]).unwrap());
        assert_eq!(two(a(&[2], ""), a(&[0, 2], "")), "313→1");
        assert_eq!(two(a(&[], "Teal"), a(&[0], "Huge")), "4[Teal]⏎14[Huge]⏎⏎1");
    }

    #[test]
    fn answers_that_do_not_fit_are_refused() {
        assert!(answer_keys(&[], &[]).is_err());
        assert!(answer_keys(&[q(false)], &[]).is_err());
        assert!(answer_keys(&[q(false)], &[a(&[], " ")]).is_err());
        assert!(answer_keys(&[q(false)], &[a(&[3], "")]).is_err());
        assert!(answer_keys(&[q(false)], &[a(&[0, 1], "")]).is_err());
        assert!(answer_keys(&[q(false)], &[a(&[0], "and")]).is_err());
        let keys = answer_keys(&[q(false)], &[a(&[], "a\r\x1b[Cb")]).unwrap();
        assert_eq!(keys[1], Key::Paste("a  [Cb".into()));
    }

    #[test]
    fn questions_are_read_whole_or_not_at_all() {
        let good = json!({"question": "Which?", "header": "H", "multiSelect": true,
            "options": [{"label": "A", "description": "first"}, {"label": "B"}]});
        let read = read_questions(&json!({ "questions": [good] }));
        assert!(read[0].multi && read[0].options.len() == 2);
        assert!(questions_text(&read).contains("- A: first"));
        assert!(read_questions(&json!({ "questions": [good, {"question": "x"}] })).is_empty());
        assert!(read_questions(&json!({ "questions": [null] })).is_empty());
        assert!(read_questions(&Value::Null).is_empty());
    }

    #[test]
    fn words_pick_options_by_label() {
        let qs = [q(false), q(true), q(true)];
        let words = ["green".to_string(), "Red, blue".into(), "Red, mauve".into()];
        assert_eq!(
            answers_from_words(&qs, &words),
            vec![a(&[1], ""), a(&[0, 2], ""), a(&[], "Red, mauve")]
        );
    }
}
