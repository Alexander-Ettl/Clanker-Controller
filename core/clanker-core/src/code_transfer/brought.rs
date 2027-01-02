//! What Bring here already put into the folder.
//!
//! The next result is compared with that, not with the state the chat was sent from. Otherwise lines that
//! came from the other computer count as edits made here, and its next change to them is a conflict.
//! Files can be taken back behind our back (`git reset`, another branch). Only a file that provably still
//! has what was brought is compared with it. For every other file the old comparison stays: a question too
//! many is better than work that goes missing without one.
use super::*;

/// Where a merge of `result` starts.
#[derive(Debug, PartialEq, Eq)]
pub enum Start {
    /// This very content is in the folder already.
    Here,
    From(String),
}

/// A note is a commit: its tree is the state to compare the next result with, and its parents are the sent
/// state, the folder after the import (whose parent is the folder before it) and the result.
struct Note {
    commit: String,
    before: String,
    after: String,
    result: String,
}

fn read_note(root: &Path, base: &str, name: &str) -> Option<Note> {
    let commit = resolve_ref(root, name).ok()?;
    let parents = git(root, &["show", "-s", "--format=%P", &commit]).ok()?;
    let mut parents = parents.split_whitespace().map(str::to_owned);
    // After the folder was sent again the hub compares with that, and so do we.
    if parents.next()? != base {
        return None;
    }
    let (after, result) = (parents.next()?, parents.next()?);
    Some(Note {
        before: first_parent(root, &after)?,
        commit,
        after,
        result,
    })
}

fn paths(root: &Path, from: &str, to: &str) -> Result<BTreeSet<String>> {
    Ok(changes(root, from, to)?
        .into_iter()
        .map(|c| c.path)
        .collect())
}

/// `onto` with the files in `take` as they are in `from`, as a tree.
fn overlay(root: &Path, onto: &str, from: &str, take: &BTreeSet<String>) -> Result<String> {
    let raw = git_with(
        root,
        &[
            "diff-tree",
            "-r",
            "-z",
            "--no-renames",
            "--raw",
            "--no-abbrev",
            onto,
            from,
        ],
        &[],
        None,
    )?;
    let (mut gone, mut put) = (Vec::new(), Vec::new());
    let mut tokens = raw.split('\0').filter(|s| !s.is_empty());
    while let (Some(meta), Some(path)) = (tokens.next(), tokens.next()) {
        let cols: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
        let [_, mode, _, id, status] = cols[..] else {
            return fail("Git described a change in an unknown way.");
        };
        if take.contains(path) {
            let list = if status == "D" { &mut gone } else { &mut put };
            list.extend_from_slice(format!("{mode} {id}\t{path}\0").as_bytes());
        }
    }
    let index = TempIndex(temp_file("index"));
    let index_path = index.path();
    let env = [("GIT_INDEX_FILE", index_path.as_str())];
    git_with(root, &["read-tree", onto], &env, None)?;
    // Files go before others come: a file may become a folder.
    gone.append(&mut put);
    if !gone.is_empty() {
        git_with(
            root,
            &["update-index", "-z", "--index-info"],
            &env,
            Some(&gone),
        )?;
    }
    Ok(git_with(root, &["write-tree"], &env, None)?
        .trim()
        .to_owned())
}

/// Where to start merging `result` from. `base` is the state the chat was sent from.
pub fn start_of(root: &Path, base: &str, result: &str, note_ref: &str) -> Result<Start> {
    check_commit(base)?;
    check_commit(result)?;
    let Some(note) = read_note(root, base, note_ref) else {
        return Ok(Start::From(base.to_owned()));
    };
    let here = snapshot_in_root(root, "Clanker: folder before remote changes")?;
    let edited = paths(root, &note.after, &here.commit)?;
    let imported = paths(root, &note.before, &note.after)?;
    // Bringing it once more changes nothing where it is still there, whatever was edited around it.
    let (again, unclear) = merged_tree(root, &note.before, &here.commit, &note.after)?;
    let missing = paths(root, &here.commit, &again)?;
    let kept = |path: &String| {
        !edited.contains(path)
            || imported.contains(path) && !missing.contains(path) && !unclear.contains(path)
    };
    let lost: BTreeSet<String> = paths(root, base, &note.commit)?
        .into_iter()
        .filter(|path| !kept(path))
        .collect();
    // These got conflict marks. Whoever edited them since has settled them, unless they are as before.
    let marked = paths(root, &note.commit, &note.result)?;
    if lost.is_empty() && paths(root, &note.result, result)?.is_empty() {
        let changed = paths(root, &note.before, &here.commit)?;
        let uncommitted = match &here.head {
            Some(head) => paths(root, head, &here.commit)?,
            None => BTreeSet::new(),
        };
        let settled = |path: &String| {
            !edited.contains(path) || changed.contains(path) && uncommitted.contains(path)
        };
        if marked.iter().all(settled) {
            return Ok(Start::Here);
        }
    }
    if lost.is_empty() {
        return Ok(Start::From(note.commit));
    }
    let tree = overlay(root, &note.commit, base, &lost)?;
    loose_commit(root, &tree, "Clanker: brought before", None).map(Start::From)
}

/// Remembers that `result` is in the folder, merged from `start`. `done` is how that went.
pub fn note_brought(
    root: &Path,
    base: &str,
    start: &str,
    result: &str,
    done: &ApplyOutcome,
    note_ref: &str,
) -> Result<()> {
    check_ref(note_ref)?;
    let after = match &done.undo {
        Some(after) => after.clone(),
        None => {
            let here = snapshot_in_root(root, "Clanker: folder before remote changes")?;
            loose_commit(
                root,
                &here.tree,
                "Clanker: folder after remote changes",
                Some(&here.commit),
            )?
        }
    };
    let mut take = paths(root, start, result)?;
    for path in &done.conflicts {
        take.remove(path);
    }
    let tree = overlay(root, start, result, &take)?;
    let note = git_with(
        root,
        &[
            "commit-tree",
            &tree,
            "-m",
            "Clanker: brought here",
            "-p",
            base,
            "-p",
            &after,
            "-p",
            result,
        ],
        &[
            ("GIT_AUTHOR_NAME", "Clanker"),
            ("GIT_AUTHOR_EMAIL", "clanker@localhost"),
            ("GIT_COMMITTER_NAME", "Clanker"),
            ("GIT_COMMITTER_EMAIL", "clanker@localhost"),
        ],
        None,
    )?;
    git(root, &["update-ref", note_ref, note.trim()]).map(|_| ())
}

/// The first of these files that still has conflict marks of an earlier import. Marks inside marks are
/// more than anybody can sort out. An example in a document has no commit id after the mark.
pub fn still_marked<'a>(root: &Path, files: &'a [String]) -> Option<&'a String> {
    files.iter().find(|path| {
        fs::read(root.join(path)).is_ok_and(|bytes| {
            bytes.split(|b| *b == b'\n').any(|line| {
                line.strip_prefix(b"<<<<<<< ").is_some_and(|id| {
                    std::str::from_utf8(id.trim_ascii_end()).is_ok_and(is_commit_id)
                })
            })
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNDO: &str = "refs/clanker/chat/undo";
    const NOTE: &str = "refs/clanker/chat/brought";

    struct Repo(PathBuf, String);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    impl Repo {
        fn new() -> Self {
            let dir = temp_file("brought");
            fs::create_dir_all(&dir).unwrap();
            let dir = fs::canonicalize(dir).unwrap();
            git(&dir, &["init", "-q", "-b", "main"]).unwrap();
            for (k, v) in [
                ("user.name", "Test"),
                ("user.email", "test@example.com"),
                ("core.autocrlf", "false"),
            ] {
                git(&dir, &["config", k, v]).unwrap();
            }
            let mut repo = Self(dir, String::new());
            repo.write("a.txt", "one\ntwo\nthree\nfour\nfive\n");
            repo.write("b.txt", "b\n");
            repo.commit();
            repo.1 = head_commit(&repo.0).unwrap();
            repo
        }
        fn write(&self, path: &str, text: &str) {
            fs::write(self.0.join(path), text).unwrap();
        }
        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.0.join(path)).unwrap_or_default()
        }
        fn commit(&self) {
            git(&self.0, &["add", "-A"]).unwrap();
            git(&self.0, &["commit", "-qm", "work"]).unwrap();
        }
        /// What the other computer answers: the sent state with these files.
        fn result(&self, files: &[(&str, &str)]) -> String {
            let mut tree = self.1.clone();
            for (path, text) in files {
                let blob = git_with(
                    &self.0,
                    &["hash-object", "-w", "--stdin"],
                    &[],
                    Some(text.as_bytes()),
                )
                .unwrap();
                let index = TempIndex(temp_file("index"));
                let index_path = index.path();
                let env = [("GIT_INDEX_FILE", index_path.as_str())];
                git_with(&self.0, &["read-tree", &tree], &env, None).unwrap();
                let info = format!("100644,{},{path}", blob.trim());
                git_with(
                    &self.0,
                    &["update-index", "--add", "--cacheinfo", &info],
                    &env,
                    None,
                )
                .unwrap();
                tree = git_with(&self.0, &["write-tree"], &env, None)
                    .unwrap()
                    .trim()
                    .to_owned();
            }
            loose_commit(&self.0, &tree, "result", Some(&self.1)).unwrap()
        }
        fn start(&self, result: &str) -> Start {
            start_of(&self.0, &self.1, result, NOTE).unwrap()
        }
        /// `None` when it was there already, otherwise the files in conflict.
        fn bring(&self, result: &str, marks: bool) -> Option<Vec<String>> {
            let Start::From(start) = self.start(result) else {
                return None;
            };
            let done = apply_result_in_root(&self.0, &start, result, UNDO, marks).unwrap();
            if done.applied {
                note_brought(&self.0, &self.1, &start, result, &done, NOTE).unwrap();
            }
            Some(done.conflicts)
        }
    }

    const FIRST: &str = "one\nagent\nthree\nfour\nfive\n";
    const SECOND: &str = "one\nagent, better\nthree\nfour\nfive\n";

    #[test]
    fn the_next_result_changes_what_the_last_one_brought() {
        let repo = Repo::new();
        let first = repo.result(&[("a.txt", FIRST), ("new.txt", "1\n")]);
        assert_eq!(repo.bring(&first, false), Some(vec![]));
        assert_eq!(repo.bring(&first, false), None, "the same once more");
        repo.write("a.txt", "one\nagent\nthree\nfour\nmine\n");
        let second = repo.result(&[("a.txt", SECOND), ("new.txt", "2\n")]);
        assert_eq!(repo.bring(&second, false), Some(vec![]));
        assert_eq!(
            repo.read("a.txt"),
            "one\nagent, better\nthree\nfour\nmine\n"
        );
        assert_eq!(repo.read("new.txt"), "2\n");
        repo.commit();
        let third = repo.result(&[("a.txt", SECOND)]);
        assert_eq!(repo.bring(&third, false), Some(vec![]));
        assert!(
            !repo.0.join("new.txt").exists(),
            "deleted there, so gone here"
        );
    }

    #[test]
    fn what_was_taken_back_here_comes_again() {
        let repo = Repo::new();
        let first = repo.result(&[("a.txt", FIRST), ("b.txt", "agent\n")]);
        repo.bring(&first, false);
        // One file, and the next result leaves it alone: it must not stay away unnoticed.
        git(&repo.0, &["checkout", "--", "b.txt"]).unwrap();
        assert_ne!(repo.start(&first), Start::Here);
        let second = repo.result(&[("a.txt", SECOND), ("b.txt", "agent\n")]);
        assert_eq!(repo.bring(&second, false), Some(vec![]));
        assert_eq!(
            (repo.read("a.txt"), repo.read("b.txt")),
            (SECOND.into(), "agent\n".into())
        );
        // All of it, with something else written on top.
        git(&repo.0, &["reset", "-q", "--hard"]).unwrap();
        repo.write("a.txt", "one\ntwo\nthree\nfour\nmine\n");
        assert_eq!(repo.bring(&second, false), Some(vec![]));
        assert_eq!(
            repo.read("a.txt"),
            "one\nagent, better\nthree\nfour\nmine\n"
        );
        assert_eq!(repo.read("b.txt"), "agent\n");
    }

    #[test]
    fn an_edit_of_the_same_size_in_the_same_second_is_seen() {
        let repo = Repo::new();
        // Git compares whole seconds here, so the index and the edit have to share one.
        let now = || {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
        };
        let started = loop {
            while now().subsec_millis() > 200 {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let second = now().as_secs();
            repo.write("a.txt", "one\ntwo\nthree\nfour\nsix.\n");
            git(&repo.0, &["add", "a.txt"]).unwrap();
            repo.write("a.txt", "one\ntwo\nthree\nfour\nmine\n");
            if now().as_secs() == second {
                break second;
            }
        };
        while now().as_secs() == started {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let here = snapshot_in_root(&repo.0, "test").unwrap();
        assert_eq!(
            git(&repo.0, &["show", &format!("{}:a.txt", here.commit)]).unwrap(),
            "one\ntwo\nthree\nfour\nmine"
        );
    }

    #[test]
    fn conflict_marks_are_written_once() {
        let repo = Repo::new();
        repo.write("a.txt", "one\nmine\nthree\nfour\nfive\n");
        let first = repo.result(&[("a.txt", FIRST), ("b.txt", "agent\n")]);
        assert_eq!(repo.bring(&first, false), Some(vec!["a.txt".to_owned()]));
        assert_eq!(repo.read("b.txt"), "b\n");
        repo.bring(&first, true);
        let files = ["b.txt".to_owned(), "a.txt".to_owned()];
        assert_eq!(still_marked(&repo.0, &files), Some(&files[1]));
        assert_eq!(repo.bring(&first, true), None, "moving home after it");
        let second = repo.result(&[("a.txt", SECOND), ("b.txt", "better\n")]);
        assert_eq!(
            repo.bring(&second, false),
            Some(vec!["a.txt".to_owned()]),
            "b.txt is no question any more"
        );
        // Settled by hand: the same result has nothing to add, a newer one asks.
        repo.write("a.txt", "one\nmine and agent\nthree\nfour\nfive\n");
        assert_eq!(still_marked(&repo.0, &files), None);
        assert_eq!(repo.start(&first), Start::Here);
        assert_eq!(repo.bring(&second, false), Some(vec!["a.txt".to_owned()]));
        // Thrown away instead: it is asked about again.
        repo.write("a.txt", "one\nmine\nthree\nfour\nfive\n");
        assert_ne!(repo.start(&first), Start::Here);
        git(&repo.0, &["checkout", "--", "a.txt"]).unwrap();
        assert_ne!(repo.start(&first), Start::Here);
    }

    #[test]
    fn a_folder_that_was_sent_again_is_the_new_start() {
        let repo = Repo::new();
        let first = repo.result(&[("a.txt", FIRST)]);
        repo.bring(&first, false);
        let sent = snapshot_in_root(&repo.0, "sent").unwrap().commit;
        assert_eq!(
            start_of(&repo.0, &sent, &first, NOTE).unwrap(),
            Start::From(sent.clone())
        );
    }

    #[test]
    fn a_file_that_became_a_folder_is_remembered() {
        let repo = Repo::new();
        let first = repo.result(&[("new", "1\n")]);
        repo.bring(&first, false);
        let second = repo.result(&[("new/x.txt", "2\n")]);
        assert_eq!(repo.bring(&second, false), Some(vec![]));
        assert_eq!(repo.start(&second), Start::Here);
        assert_eq!(repo.read("new/x.txt"), "2\n");
    }
}
