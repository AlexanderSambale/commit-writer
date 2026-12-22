#!/usr/bin/env node
// Header shape + gitmoji allowlist check for commit messages.
// Usage: node gitmoji-check.ts "<header line>"
// Exit 0 = valid. Exit 1 = error text on stderr (feeds the repair loop).

// Minimal ambient declarations (no @types/node in this repo; node strips types).
declare const process: {
  argv: string[];
  stderr: { write(s: string): void };
  exit(code?: number): never;
};

const HEADER_PATTERN = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?): :([a-z0-9_+-]+): (.+)$/;
const SUBJECT_MAX = 72;

const ALLOWED = new Set([
  'art', 'zap', 'fire', 'bug', 'ambulance', 'sparkles', 'memo', 'rocket',
  'lipstick', 'tada', 'white_check_mark', 'lock', 'closed_lock_with_key',
  'bookmark', 'rotating_light', 'construction', 'green_heart', 'arrow_down',
  'arrow_up', 'pushpin', 'construction_worker', 'chart_with_upwards_trend',
  'recycle', 'heavy_plus_sign', 'heavy_minus_sign', 'wrench', 'hammer',
  'globe_with_meridians', 'pencil2', 'poop', 'rewind',
  'twisted_rightwards_arrows', 'package', 'alien', 'truck', 'page_facing_up',
  'boom', 'bento', 'wheelchair', 'bulb', 'beers', 'speech_balloon',
  'card_file_box', 'loud_sound', 'mute', 'busts_in_silhouette',
  'children_crossing', 'building_construction', 'iphone', 'clown_face', 'egg',
  'see_no_evil', 'camera_flash', 'alembic', 'mag', 'label', 'seedling',
  'triangular_flag_on_post', 'goal_net', 'dizzy', 'wastebasket',
  'passport_control', 'adhesive_bandage', 'monocle_face', 'coffin',
  'test_tube', 'necktie', 'stethoscope', 'bricks', 'technologist',
  'money_with_wings', 'thread', 'safety_vest',
]);

function fail(msg: string): never {
  process.stderr.write(`gitmoji-check: ${msg}\n`);
  process.exit(1);
}

const header = process.argv[2] ?? '';
const match = HEADER_PATTERN.exec(header);

if (!match) {
  fail(
    `header must be "type(scope)!: :gitmoji: subject" — the colon after type/scope is ` +
      `mandatory, never a bare space: ${JSON.stringify(header)}`,
  );
}
const code = match[4];
const subject = match[5];
if (code === undefined || subject === undefined) {
  fail(`internal: header matched pattern but captures missing: ${JSON.stringify(header)}`);
}
if (!ALLOWED.has(code)) {
  fail(`unknown gitmoji code :${code}: ; pick one from the ALLOWED list in gitmoji-check.ts`);
}
if (subject.length > SUBJECT_MAX) {
  fail(`subject is ${subject.length} chars, max ${SUBJECT_MAX}: ${JSON.stringify(subject)}`);
}
process.exit(0);