# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-beta.1]

First public beta.

### Added
- A view, ribbon button and commands for folders of the vault that are their own Git repositories.
- Three modes: independent (kept out of the vault repository, the default), submodule and subtree.
- One-click Sync: fetch, pull what is incoming, push what is outgoing. Incoming commits and files are listed before you pull. Optional background checking and safe auto-pull.
- Status, stage, commit, diff, discard, branch switching, pull and push for each folder.
- Guided setup for a new folder, an existing repository or a remote address, with every command shown before it runs.
- Guided teardown from any mode: finish and keep the files, finish and remove the folder, keep as independent, or stop managing. A copy is saved outside the vault before anything is deleted.
- One-click repair for a nested repository the vault repository would record as a broken embedded repository.
- Read-only awareness of the obsidian-git plugin.
