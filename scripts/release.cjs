#!/usr/bin/env node

/**
 * Release Automation Script (Hardened)
 * Automates:
 * 1. Git branch check (main only)
 * 2. Git working tree clean check
 * 3. Strict SemVer validation & version bump (package.json & package-lock.json)
 * 4. Automatic release notes generation from git history
 * 5. Production lint, unit test, and build checks
 * 6. Local commit and tag (shell-free via execFileSync)
 * 7. Git push to origin
 * 8. Creating GitHub Release via REST API
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const https = require('https');
const readline = require('readline');
const { Writable } = require('stream');

const repoOwner = 'rQC2Qm7p7U';
const repoName = 'image-compressor';
const PROJECT_ROOT = path.join(__dirname, '..');

const SEMVER_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SAFE_TAG_REGEX = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ALLOWED_BUMP_TYPES = new Set(['patch', 'minor', 'major']);

// Color logging helpers
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m'
};

function log(msg, color = colors.reset) {
  console.log(`${color}${msg}${colors.reset}`);
}

function errorLog(msg) {
  console.error(`${colors.red}${colors.bright}Error: ${msg}${colors.reset}`);
}

function isValidSemver(version) {
  return typeof version === 'string' && SEMVER_REGEX.test(version);
}

/**
 * Executes git directly without spawning a shell (prevents command injection).
 * @param {string[]} gitArgs
 */
function runGit(gitArgs) {
  if (!Array.isArray(gitArgs) || gitArgs.some((arg) => typeof arg !== 'string')) {
    throw new Error('runGit expects an array of string arguments.');
  }
  try {
    return execFileSync('git', gitArgs, {
      encoding: 'utf8',
      cwd: PROJECT_ROOT,
    }).trim();
  } catch {
    throw new Error(`Git command failed: git ${gitArgs.join(' ')}`);
  }
}

/**
 * Runs a predefined npm script without shell interpolation where possible.
 * @param {'lint' | 'test' | 'build'} scriptName
 */
function runNpmScript(scriptName) {
  const allowedScripts = new Set(['lint', 'test', 'build']);
  if (!allowedScripts.has(scriptName)) {
    throw new Error(`Disallowed npm script: ${scriptName}`);
  }

  if (process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) {
    execFileSync(process.execPath, [process.env.npm_execpath, 'run', scriptName], {
      stdio: 'inherit',
      cwd: PROJECT_ROOT,
    });
    return;
  }

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmBin, ['run', scriptName], {
    stdio: 'inherit',
    cwd: PROJECT_ROOT,
    shell: process.platform === 'win32',
  });
}

// Standard prompt helper
function askQuestion(query) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  return new Promise((resolve) => rl.question(query, (ans) => {
    rl.close();
    resolve(ans.trim());
  }));
}

// Masked prompt helper so secrets are never echoed to terminal stdout
function askSecretQuestion(query) {
  let muted = false;
  const mutableStdout = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        process.stdout.write(chunk, encoding);
      }
      callback();
    }
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true
  });

  return new Promise((resolve) => {
    rl.question(query, (ans) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(ans.trim());
    });
    muted = true;
  });
}

// Main execution function
async function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes('--dry-run');
  const isNonInteractive = args.includes('--non-interactive');

  if (args.includes('--token') || args.some((a) => a.startsWith('--token='))) {
    errorLog(
      'Passing tokens via --token CLI flag is disabled because process arguments leak to `ps` and shell history. Use RELEASE_TOKEN or GITHUB_TOKEN environment variables instead.'
    );
    process.exit(1);
  }

  const bumpArgIndex = args.indexOf('--bump');
  const bumpType = bumpArgIndex !== -1 ? args[bumpArgIndex + 1] : null;

  const versionArgIndex = args.indexOf('--version');
  const customVersion = versionArgIndex !== -1 ? args[versionArgIndex + 1] : null;

  log('==================================================', colors.cyan);
  log('       🚀  GITHUB RELEASE AUTOMATION SUITE         ', colors.cyan + colors.bright);
  log('==================================================', colors.cyan);

  try {
    // 1. Safety Checks
    log('\n🔍 Running pre-release safety checks...', colors.yellow);

    if (!fs.existsSync(path.join(PROJECT_ROOT, '.git'))) {
      throw new Error('Not a git repository. Please run this from the project root.');
    }

    const currentBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    log(`Current branch: ${currentBranch}`, colors.blue);
    if (currentBranch !== 'main') {
      throw new Error('Releases must be initiated from the "main" branch.');
    }

    const status = runGit(['status', '--porcelain']);
    if (status) {
      log('Uncommitted changes detected:\n' + status, colors.red);
      throw new Error('Working directory is not clean. Please commit or stash changes before releasing.');
    }
    log('✓ Git working tree is clean.', colors.green);

    // 2. Load package.json version
    const packageJsonPath = path.join(PROJECT_ROOT, 'package.json');
    const packageLockJsonPath = path.join(PROJECT_ROOT, 'package-lock.json');

    if (!fs.existsSync(packageJsonPath)) {
      throw new Error('package.json not found.');
    }

    const packageData = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
    const oldVersion = packageData.version;
    if (!isValidSemver(oldVersion)) {
      throw new Error(`Invalid current version in package.json: ${String(oldVersion)}`);
    }
    log(`Current version: ${oldVersion}`, colors.blue);

    // 3. Determine next version
    let newVersion = '';
    if (customVersion !== null) {
      if (!isValidSemver(customVersion)) {
        throw new Error('Invalid --version value. Expected strict SemVer format (e.g. 1.6.1 or 1.7.0-beta.1).');
      }
      newVersion = customVersion;
    } else if (bumpType !== null) {
      if (!ALLOWED_BUMP_TYPES.has(bumpType)) {
        throw new Error('Invalid --bump value. Allowed values: patch, minor, major.');
      }
      newVersion = bumpVersion(oldVersion, bumpType);
    } else if (isNonInteractive) {
      newVersion = bumpVersion(oldVersion, 'patch');
    } else {
      log('\nSelect version bump type:', colors.cyan);
      log(`1. Patch (→ ${bumpVersion(oldVersion, 'patch')})`);
      log(`2. Minor (→ ${bumpVersion(oldVersion, 'minor')})`);
      log(`3. Major (→ ${bumpVersion(oldVersion, 'major')})`);
      log('4. Custom version');

      const choice = await askQuestion('Enter choice (1-4, default 1): ');
      if (choice === '2') {
        newVersion = bumpVersion(oldVersion, 'minor');
      } else if (choice === '3') {
        newVersion = bumpVersion(oldVersion, 'major');
      } else if (choice === '4') {
        newVersion = await askQuestion('Enter custom version (e.g. 1.6.1): ');
      } else {
        newVersion = bumpVersion(oldVersion, 'patch');
      }
    }

    if (!isValidSemver(newVersion)) {
      throw new Error('Invalid version format. Use strict SemVer format (X.Y.Z).');
    }

    log(`Target release version: ${newVersion}`, colors.cyan + colors.bright);

    // Verify tag does not already exist
    const tagExists = runGit(['tag', '-l', `v${newVersion}`]);
    if (tagExists) {
      throw new Error(`Git tag v${newVersion} already exists locally.`);
    }

    // 4. Retrieve GitHub Token
    let githubToken = process.env.RELEASE_TOKEN || process.env.GITHUB_TOKEN || null;

    if (!githubToken) {
      const envPath = path.join(PROJECT_ROOT, '.env');
      if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        const match = envContent.match(/^\s*(?!#)(?:RELEASE_TOKEN|GITHUB_TOKEN)\s*=\s*(.+)/m);
        if (match) {
          githubToken = match[1].trim().replace(/^['"]|['"]$/g, '');
        }
      }
    }

    if (!githubToken) {
      try {
        const ghCliToken = execFileSync('gh', ['auth', 'token'], {
          encoding: 'utf8',
          cwd: PROJECT_ROOT,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (ghCliToken) {
          githubToken = ghCliToken;
        }
      } catch {
        // GitHub CLI not installed or not logged in; fall through to prompt/error
      }
    }

    if (!githubToken && !isDryRun) {
      if (isNonInteractive) {
        throw new Error('GitHub token not found. Please set RELEASE_TOKEN or GITHUB_TOKEN env variable.');
      } else {
        githubToken = await askSecretQuestion('GitHub Personal Access Token not found. Enter token (hidden): ');
        if (!githubToken) {
          throw new Error('GitHub token is required to create a remote release.');
        }
      }
    }

    // 5. Update version files before build verification so __APP_VERSION__ matches newVersion
    const origPkgRaw = fs.readFileSync(packageJsonPath, 'utf8');
    const origLockRaw = fs.existsSync(packageLockJsonPath)
      ? fs.readFileSync(packageLockJsonPath, 'utf8')
      : null;

    const restoreVersionFiles = () => {
      fs.writeFileSync(packageJsonPath, origPkgRaw, 'utf8');
      if (origLockRaw !== null) {
        fs.writeFileSync(packageLockJsonPath, origLockRaw, 'utf8');
      }
    };

    packageData.version = newVersion;
    fs.writeFileSync(packageJsonPath, JSON.stringify(packageData, null, 2) + '\n', 'utf8');

    if (origLockRaw !== null) {
      try {
        const lockData = JSON.parse(origLockRaw);
        lockData.version = newVersion;
        if (lockData.packages && lockData.packages['']) {
          lockData.packages[''].version = newVersion;
        }
        fs.writeFileSync(packageLockJsonPath, JSON.stringify(lockData, null, 2) + '\n', 'utf8');
      } catch {
        log('Warning: Failed to update version in package-lock.json', colors.yellow);
      }
    }

    // 6. Lint, Test, and Production Build Gate
    log('\n🏗 Running lint, unit tests, and compilation checks...', colors.yellow);
    try {
      log('Running: npm run lint', colors.blue);
      runNpmScript('lint');
      log('✓ Lint verification passed.', colors.green);

      log('Running: npm run test', colors.blue);
      runNpmScript('test');
      log('✓ Unit tests passed.', colors.green);

      log('Running: npm run build', colors.blue);
      runNpmScript('build');
      log('✓ Production build passed.', colors.green);
    } catch {
      restoreVersionFiles();
      throw new Error('Verification gate (lint/test/build) failed. Reverted version files.');
    }

    // 7. Generate Release Notes
    log('\n📝 Auto-generating release notes from git history...', colors.yellow);

    let lastTag = '';
    try {
      const candidateTag = runGit(['describe', '--tags', '--abbrev=0']);
      if (SAFE_TAG_REGEX.test(candidateTag)) {
        lastTag = candidateTag;
      } else {
        log('Warning: Latest git tag has non-standard format; falling back to full history.', colors.yellow);
      }
    } catch {
      log('No previous tags found. Generating release notes from initial commit.', colors.yellow);
    }

    const logArgs = lastTag ? ['log', `${lastTag}..HEAD`, '--oneline'] : ['log', '--oneline'];
    const commits = runGit(logArgs).split('\n').filter(Boolean);

    const features = [];
    const fixes = [];
    const polish = [];

    commits.forEach((commit) => {
      const msg = commit.replace(/^[0-9a-f]+\s+/i, '');
      const lower = msg.toLowerCase();
      if (lower.startsWith('feat') || msg.includes('✨')) {
        features.push(msg);
      } else if (lower.startsWith('fix') || lower.startsWith('bug') || msg.includes('🐞')) {
        fixes.push(msg);
      } else {
        polish.push(msg);
      }
    });

    let releaseBody = '';

    if (features.length > 0) {
      releaseBody += '✨ New Features\n';
      features.forEach((f) => {
        releaseBody += `- ${formatCommitMessage(f)}\n`;
      });
      releaseBody += '\n';
    }

    if (polish.length > 0) {
      releaseBody += '🚀 UX/UI Polish & Performance\n';
      polish.forEach((p) => {
        releaseBody += `- ${formatCommitMessage(p)}\n`;
      });
      releaseBody += '\n';
    }

    if (fixes.length > 0) {
      releaseBody += '🐞 Bug Fixes & Stability\n';
      fixes.forEach((f) => {
        releaseBody += `- ${formatCommitMessage(f)}\n`;
      });
      releaseBody += '\n';
    }

    if (lastTag) {
      releaseBody += `Full Changelog: ${lastTag}...v${newVersion}`;
    } else {
      releaseBody += 'Initial Release';
    }

    const releaseTitle = `Release v${newVersion} - ${getReleaseTitleSnippet(features, polish, fixes)}`;

    log('\n--- Release Notes Preview ---', colors.cyan);
    log(`Title: ${releaseTitle}`, colors.bright);
    log(`Body:\n${releaseBody}`);
    log('-----------------------------\n', colors.cyan);

    const tempNotesPath = path.join(PROJECT_ROOT, '.github/RELEASE_NOTES_TEMP.md');
    fs.mkdirSync(path.dirname(tempNotesPath), { recursive: true });
    fs.writeFileSync(tempNotesPath, `# ${releaseTitle}\n\n${releaseBody}`, 'utf8');
    log('Draft release notes saved to: .github/RELEASE_NOTES_TEMP.md', colors.blue);

    // 8. Interactive Confirmation
    if (!isNonInteractive) {
      const confirm = await askQuestion(`Proceed with creating release v${newVersion}? (y/N): `);
      if (confirm.toLowerCase() !== 'y' && confirm.toLowerCase() !== 'yes') {
        log('Release aborted by user.', colors.yellow);
        restoreVersionFiles();
        cleanupTempNotes();
        return;
      }
    }

    // 9. Commit and Tag Process
    log('\n💾 Committing version bump and tagging...', colors.yellow);

    try {
      log('Staging files...', colors.blue);
      runGit(['add', '--', 'package.json', 'package-lock.json']);

      log('Creating version bump commit...', colors.blue);
      runGit(['commit', '-m', `chore: bump version to ${newVersion}`]);

      log('Creating local tag...', colors.blue);
      runGit(['tag', '-a', `v${newVersion}`, '-m', `Release v${newVersion}`]);
      log(`✓ Tag v${newVersion} created locally.`, colors.green);
    } catch (gitErr) {
      errorLog('Failed during git operations. Rolling back version files...');
      runGit(['checkout', '--', 'package.json', 'package-lock.json']);
      throw gitErr;
    }

    // 10. Push changes & Remote tagging
    if (isDryRun) {
      log('\n⚠️ DRY-RUN MODE: Skipping git push and GitHub API release creation.', colors.yellow + colors.bright);
      log('Rolling back local commit and tag to leave working directory clean...', colors.blue);
      runGit(['tag', '-d', `v${newVersion}`]);
      runGit(['reset', '--hard', 'HEAD~1']);
      log('✓ Local changes reverted successfully.', colors.green);
      cleanupTempNotes();
      return;
    }

    log('\n📤 Pushing changes to remote origin...', colors.yellow);
    try {
      runGit(['push', 'origin', 'main']);
      runGit(['push', 'origin', `v${newVersion}`]);
      log('✓ Pushed to GitHub successfully.', colors.green);
    } catch (pushErr) {
      errorLog('Pushing to remote origin failed.');
      log('Initiating rollback of local commit and tag...', colors.yellow);
      runGit(['tag', '-d', `v${newVersion}`]);
      runGit(['reset', '--hard', 'HEAD~1']);
      throw new Error(`Failed to push tag/commits: ${pushErr.message}`);
    }

    // 11. Call GitHub API to create release
    log('\n🌐 Creating GitHub Release via API...', colors.yellow);
    await createGithubRelease(githubToken, newVersion, releaseTitle, releaseBody);

    log('\n🎉 RELEASE COMPLETED SUCCESSFULLY!', colors.green + colors.bright);
    log(`Release URL: https://github.com/${repoOwner}/${repoName}/releases/tag/v${newVersion}`, colors.cyan);

    cleanupTempNotes();
  } catch (err) {
    errorLog(err.message);
    process.exit(1);
  }
}

function cleanupTempNotes() {
  const tempNotesPath = path.join(PROJECT_ROOT, '.github/RELEASE_NOTES_TEMP.md');
  if (fs.existsSync(tempNotesPath)) {
    try {
      fs.unlinkSync(tempNotesPath);
    } catch {
      // Ignore
    }
  }
}

function bumpVersion(version, type) {
  if (!isValidSemver(version)) {
    throw new Error(`Cannot bump invalid SemVer string: ${String(version)}`);
  }
  const core = version.split('-')[0];
  const parts = core.split('.');
  let major = parseInt(parts[0], 10);
  let minor = parseInt(parts[1], 10);
  let patch = parseInt(parts[2], 10);

  if (type === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (type === 'minor') {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return `${major}.${minor}.${patch}`;
}

function formatCommitMessage(msg) {
  let cleaned = msg.trim();
  cleaned = cleaned.replace(/^(feat|fix|docs|style|refactor|perf|test|chore|ci)(?:\([^)]+\))?:\s*/i, '');
  cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  cleaned = cleaned.replace(/`([^`]+)`/g, '**$1**');
  return cleaned;
}

function getReleaseTitleSnippet(feats, polish, fixes) {
  const words = [];
  if (feats.length > 0) words.push('New Features');
  if (polish.length > 0) words.push('UI/UX Polish');
  if (fixes.length > 0) words.push('Stability Fixes');
  return words.join(' & ') || 'Update';
}

function createGithubRelease(token, version, title, body) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      tag_name: `v${version}`,
      target_commitish: 'main',
      name: title,
      body: body,
      draft: false,
      prerelease: version.includes('-')
    });

    const options = {
      hostname: 'api.github.com',
      port: 443,
      path: `/repos/${repoOwner}/${repoName}/releases`,
      method: 'POST',
      headers: {
        'User-Agent': 'NodeJS-Release-Script',
        'Authorization': `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const req = https.request(options, (res) => {
      let responseBody = '';
      res.on('data', (chunk) => {
        responseBody += chunk;
      });

      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          log(`✓ GitHub Release created. (HTTP ${res.statusCode})`, colors.green);
          resolve();
        } else {
          reject(new Error(`GitHub API returned error ${res.statusCode}`));
        }
      });
    });

    req.setTimeout(30_000, () => {
      req.destroy(new Error('GitHub API request timed out after 30s'));
    });

    req.on('error', (e) => {
      reject(new Error(`Network error creating GitHub release: ${e.message}`));
    });

    req.write(postData);
    req.end();
  });
}

if (require.main === module) {
  main();
}

module.exports = {
  isValidSemver,
  bumpVersion,
  formatCommitMessage,
};
