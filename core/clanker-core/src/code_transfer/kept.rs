//! Copies of a folder from before a turn, new files included.
//!
//! An agent may run `git reset --hard` or `git clean` over work that somebody else has not committed yet.
//! These copies have a name, so Git does not clear them away, and there are only a few of them.
use super::*;

const SPACE: &str = "refs/clanker/kept/";
const COPIES: usize = 20;

fn names(root: &Path) -> Result<Vec<String>> {
    Ok(git(root, &["for-each-ref", "--format=%(refname)", SPACE])?
        .lines()
        .map(str::to_owned)
        .collect())
}

/// Keeps a copy of the folder when it has uncommitted work, and returns its commit. Secrets, very large
/// files and rendered media in `tmp/` stay out, as with everything that is copied.
pub fn keep_folder(root: &Path) -> Result<Option<String>> {
    if git(root, &["status", "--porcelain"])?.is_empty() {
        return Ok(None);
    }
    let old = names(root)?;
    // The names sort by time.
    let last = old.last().and_then(|name| resolve_ref(root, name).ok());
    let snap = remote_snapshot(root, "Clanker: folder before a turn", last.as_deref())?;
    if snap.head.as_deref() == Some(snap.commit.as_str()) {
        return Ok(None);
    }
    if last.as_deref() != Some(snap.commit.as_str()) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        git(
            root,
            &["update-ref", &format!("{SPACE}{now:015}"), &snap.commit],
        )?;
        let over = (old.len() + 1).saturating_sub(COPIES);
        for name in old.iter().take(over) {
            delete_ref(root, name)?;
        }
    }
    Ok(Some(snap.commit))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_has_new_files_and_old_copies_go() {
        let root = temp_file("kept");
        fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "Test"), ("user.email", "test@example.com")] {
            git(&root, &["config", k, v]).unwrap();
        }
        fs::write(root.join("a.txt"), "1\n").unwrap();
        git(&root, &["add", "-A"]).unwrap();
        git(&root, &["commit", "-qm", "first"]).unwrap();
        assert_eq!(keep_folder(&root).unwrap(), None, "nothing to lose");
        fs::write(root.join("new.txt"), "fresh\n").unwrap();
        fs::write(root.join(".env"), "KEY=1\n").unwrap();
        let copy = keep_folder(&root).unwrap().unwrap();
        assert_eq!(keep_folder(&root).unwrap().as_ref(), Some(&copy));
        assert_eq!(names(&root).unwrap().len(), 1, "the same only once");
        git(&root, &["clean", "-fdq"]).unwrap();
        assert_eq!(
            git(&root, &["show", &format!("{copy}:new.txt")]).unwrap(),
            "fresh"
        );
        assert!(git(&root, &["show", &format!("{copy}:.env")]).is_err());
        for n in 0..COPIES + 2 {
            fs::write(root.join("new.txt"), n.to_string()).unwrap();
            keep_folder(&root).unwrap();
            thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(names(&root).unwrap().len(), COPIES);
        assert!(git(&root, &["rev-parse", &copy]).is_ok());
        git(&root, &["update-ref", "-d", "refs/heads/main"]).unwrap();
        assert!(!has_refs(&root), "copies do not keep a repository");
        let _ = fs::remove_dir_all(&root);
    }
}
