import type { Argument, Command, Option } from 'commander';
import { z } from 'zod';
import { createProgram } from '../../src/cli.js';
import { ExitCode, errorResultSchema } from '../../src/errors.js';
import { analyzeResultSchema } from '../../src/commands/analyze.js';
import { audioBuildSchema } from '../../src/commands/audio-build.js';
import { beatsCommandResultSchema } from '../../src/commands/beats.js';
import { audioProfileSchema } from '../../src/audio/profile.js';
import { musicSearchSchema, sfxSearchSchema } from '../../src/audio/search.js';
import { auditResultSchema } from '../../src/commands/audit.js';
import { compareResultSchema } from '../../src/commands/compare.js';
import { compositeResultSchema } from '../../src/commands/composite.js';
import { cutoutResultSchema } from '../../src/commands/cutout.js';
import { doctorReportSchema } from '../../src/commands/doctor.js';
import { exportMltResultSchema, exportOtioResultSchema } from '../../src/commands/export.js';
import { gradeResultSchema } from '../../src/commands/grade.js';
import { initResultSchema } from '../../src/commands/init.js';
import { inspectResultSchema } from '../../src/commands/inspect.js';
import { newResultSchema } from '../../src/commands/new.js';
import { patchResultSchema } from '../../src/commands/patch.js';
import { remuxAudioResultSchema } from '../../src/commands/remux-audio.js';
import { renderOverlayResultSchema } from '../../src/commands/render-overlay.js';
import { routeResultSchema } from '../../src/routing/capabilities.js';
import { startResultSchema } from '../../src/commands/start.js';
import { syncResultSchema } from '../../src/commands/sync.js';
import { retimeResultSchema, rollResultSchema } from '../../src/commands/timeline-retime.js';
import { tracksResultSchema } from '../../src/commands/tracks.js';
import { transcribeResultSchema } from '../../src/commands/transcribe.js';
import { vfxPresetsResultSchema, vfxRenderResultSchema } from '../../src/commands/vfx.js';
import { renderRangeResultSchema } from '../../src/commands/render-range.js';
import { zoomResultSchema } from '../../src/commands/zoom.js';
import { checkResultSchema, diffResultSchema } from '../../src/diff/schemas.js';

/** The `--json` result schema printed by each command on success. Every command must be listed. */
export const JSON_RESULT_SCHEMAS: Record<string, z.ZodType> = {
  doctor: doctorReportSchema,
  init: initResultSchema,
  zoom: zoomResultSchema,
  analyze: analyzeResultSchema,
  'timeline retime': retimeResultSchema,
  'timeline roll': rollResultSchema,
  'audio profile': audioProfileSchema,
  'audio build': audioBuildSchema,
  beats: beatsCommandResultSchema,
  'music search': musicSearchSchema,
  'sfx search': sfxSearchSchema,
  compare: compareResultSchema,
  inspect: inspectResultSchema,
  new: newResultSchema,
  start: startResultSchema,
  grade: gradeResultSchema,
  cutout: cutoutResultSchema,
  'render-overlay': renderOverlayResultSchema,
  composite: compositeResultSchema,
  'export otio': exportOtioResultSchema,
  'export mlt': exportMltResultSchema,
  'vfx presets': vfxPresetsResultSchema,
  'vfx render': vfxRenderResultSchema,
  route: routeResultSchema,
  'remux-audio': remuxAudioResultSchema,
  patch: patchResultSchema,
  audit: auditResultSchema,
  tracks: tracksResultSchema,
  sync: syncResultSchema,
  transcribe: transcribeResultSchema,
  'render-range': renderRangeResultSchema,
  diff: diffResultSchema,
  check: checkResultSchema,
};

const HELP_WIDTH = 120;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface ArgumentContract {
  name: string;
  description: string;
  required: boolean;
  variadic: boolean;
  default: Json;
  choices: string[] | null;
}

export interface OptionContract {
  flags: string;
  long: string | null;
  short: string | null;
  /** Whether the flag takes a value: `<value>` (required), `[value]` (optional) or none (boolean). */
  value: 'required' | 'optional' | 'none';
  variadic: boolean;
  /** `requiredOption()`: the flag must be given. */
  mandatory: boolean;
  negate: boolean;
  default: Json;
  choices: string[] | null;
  description: string;
}

export interface CommandContract {
  name: string;
  description: string;
  arguments: ArgumentContract[];
  options: OptionContract[];
  help: string[];
  jsonResult: Json;
}

export interface CliContract {
  $comment: string;
  bin: string;
  exitCodes: Record<string, number>;
  globalOptions: OptionContract[];
  help: string[];
  commands: CommandContract[];
  jsonError: Json;
}

const toJson = (value: unknown): Json => (value === undefined ? null : (JSON.parse(JSON.stringify(value)) as Json));

function argumentContract(argument: Argument): ArgumentContract {
  return {
    name: argument.name(),
    description: argument.description,
    required: argument.required,
    variadic: argument.variadic,
    default: toJson(argument.defaultValue),
    choices: argument.argChoices ? [...argument.argChoices] : null,
  };
}

function optionContract(option: Option): OptionContract {
  return {
    flags: option.flags,
    long: option.long ?? null,
    short: option.short ?? null,
    value: option.required ? 'required' : option.optional ? 'optional' : 'none',
    variadic: option.variadic,
    mandatory: option.mandatory,
    negate: option.negate,
    default: toJson(option.defaultValue),
    choices: option.argChoices ? [...option.argChoices] : null,
    description: option.description,
  };
}

function helpLines(command: Command): string[] {
  command.configureHelp({ helpWidth: HELP_WIDTH });
  command.configureOutput({ getOutHasColors: () => false });
  return command.helpInformation().trimEnd().split('\n').map((line) => line.trimEnd());
}

export function jsonSchemaOf(schema: z.ZodType): Json {
  return toJson(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'throw' }));
}

/** Builds the public CLI contract: commands, arguments, options, exit codes and `--json` result schemas. */
export function buildContract(): CliContract {
  const program = createProgram();
  const leaves = program.commands.flatMap(command => command.commands.length ? command.commands : [command]);
  const commands = leaves.map((command): CommandContract => {
    const name = command.parent === program ? command.name() : `${command.parent!.name()} ${command.name()}`;
    const schema = JSON_RESULT_SCHEMAS[name];
    if (!schema) throw new Error(`No --json result schema registered for command "${name}" in test/__contract__/contract.ts.`);
    return {
      name,
      description: command.description(),
      arguments: command.registeredArguments.map(argumentContract),
      options: command.options.map(optionContract),
      help: helpLines(command),
      jsonResult: jsonSchemaOf(schema),
    };
  });
  return {
    $comment: 'Public CLI contract of `bayaan`. Generated by `npm run contract:update`; checked by test/contract.test.ts.',
    bin: program.name(),
    exitCodes: { ...ExitCode },
    globalOptions: program.options.map(optionContract),
    help: helpLines(program),
    commands,
    jsonError: jsonSchemaOf(errorResultSchema),
  };
}

export type ChangeKind = 'breaking' | 'additive' | 'docs';

export interface ContractChange {
  kind: ChangeKind;
  path: string;
  detail: string;
}

const DOC_KEYS = new Set(['description', 'title', '$comment', 'examples']);
/** Schema arrays whose growth widens the output shape (a consumer may meet a value it does not handle). */
const WIDENING_ARRAYS = new Set(['anyOf', 'oneOf', 'type']);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (value: unknown): value is { [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value);
const lastKey = (path: string) => path.slice(path.lastIndexOf('.') + 1);

function compareSet(key: 'required' | 'enum', path: string, before: Json[], after: Json[], knownFields: Set<string>, changes: ContractChange[]): void {
  const [oldSet, newSet] = [before, after].map((list) => new Set(list.map((item) => JSON.stringify(item)))) as [Set<string>, Set<string>];
  for (const item of oldSet) {
    if (newSet.has(item)) continue;
    changes.push({ kind: 'breaking', path, detail: key === 'required' ? `field ${item} is no longer always present` : `removed enum value ${item}` });
  }
  for (const item of newSet) {
    if (oldSet.has(item)) continue;
    if (key === 'enum') changes.push({ kind: 'additive', path, detail: `added enum value ${item}` });
    else if (knownFields.has(JSON.parse(item) as string)) changes.push({ kind: 'breaking', path, detail: `existing field ${item} became required` });
    else changes.push({ kind: 'additive', path, detail: `new field ${item} is required` });
  }
}

/** Compares two JSON Schemas of command output (what consumers of `--json` read). */
export function compareSchemas(path: string, before: Json, after: Json, changes: ContractChange[]): void {
  if (same(before, after)) return;
  if (isObject(before) && isObject(after)) {
    const knownFields = new Set(isObject(before.properties) ? Object.keys(before.properties) : []);
    for (const [key, old] of Object.entries(before)) {
      const at = `${path}.${key}`;
      const now = after[key];
      if (now === undefined) {
        changes.push({ kind: DOC_KEYS.has(key) ? 'docs' : 'breaking', path: at, detail: `removed schema keyword "${key}"` });
      } else if (key === 'properties' && isObject(old) && isObject(now)) {
        for (const [name, schema] of Object.entries(old)) {
          const next = now[name];
          if (next === undefined) changes.push({ kind: 'breaking', path: `${at}.${name}`, detail: 'removed JSON field' });
          else compareSchemas(`${at}.${name}`, schema, next, changes);
        }
        for (const name of Object.keys(now)) {
          if (!(name in old)) changes.push({ kind: 'additive', path: `${at}.${name}`, detail: 'added JSON field' });
        }
      } else if ((key === 'required' || key === 'enum') && Array.isArray(old) && Array.isArray(now)) {
        compareSet(key, at, old, now, knownFields, changes);
      } else {
        compareSchemas(at, old, now, changes);
      }
    }
    for (const key of Object.keys(after)) {
      if (!(key in before)) {
        changes.push({ kind: DOC_KEYS.has(key) ? 'docs' : 'additive', path: `${path}.${key}`, detail: `added schema keyword "${key}"` });
      }
    }
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const widening = WIDENING_ARRAYS.has(lastKey(path));
    before.forEach((item, index) => {
      const next = after[index];
      if (next === undefined) changes.push({ kind: 'breaking', path: `${path}[${index}]`, detail: `removed ${JSON.stringify(item)}` });
      else compareSchemas(`${path}[${index}]`, item, next, changes);
    });
    after.slice(before.length).forEach((item, offset) => {
      changes.push({
        kind: widening ? 'breaking' : 'additive',
        path: `${path}[${before.length + offset}]`,
        detail: `added ${JSON.stringify(item)}${widening ? ' (widens the output type)' : ''}`,
      });
    });
    return;
  }
  changes.push({
    kind: DOC_KEYS.has(lastKey(path)) ? 'docs' : 'breaking',
    path,
    detail: `changed ${JSON.stringify(before)} → ${JSON.stringify(after)}`,
  });
}

function compareChoices(path: string, before: string[] | null, after: string[] | null, changes: ContractChange[]): void {
  if (after === null) changes.push({ kind: 'additive', path, detail: 'choices no longer restricted' });
  else if (before === null || before.some((choice) => !after.includes(choice))) changes.push({ kind: 'breaking', path, detail: 'choices narrowed' });
  else changes.push({ kind: 'additive', path, detail: 'choices added' });
}

function compareOptions(path: string, before: OptionContract[], after: OptionContract[], changes: ContractChange[]): void {
  const keyOf = (option: OptionContract) => option.long ?? option.short ?? option.flags;
  const afterByKey = new Map(after.map((option) => [keyOf(option), option]));
  const beforeKeys = new Set(before.map(keyOf));
  for (const old of before) {
    const at = `${path} ${keyOf(old)}`;
    const now = afterByKey.get(keyOf(old));
    if (!now) {
      changes.push({ kind: 'breaking', path: at, detail: 'removed option' });
      continue;
    }
    if (old.short !== now.short) {
      changes.push({ kind: old.short === null ? 'additive' : 'breaking', path: at, detail: `short flag ${old.short} → ${now.short}` });
    }
    if (old.value !== now.value) changes.push({ kind: 'breaking', path: at, detail: `value ${old.value} → ${now.value}` });
    if (old.variadic !== now.variadic) changes.push({ kind: 'breaking', path: at, detail: `variadic ${old.variadic} → ${now.variadic}` });
    if (old.negate !== now.negate) changes.push({ kind: 'breaking', path: at, detail: `negate ${old.negate} → ${now.negate}` });
    if (old.mandatory !== now.mandatory) {
      changes.push({
        kind: now.mandatory ? 'breaking' : 'additive',
        path: at,
        detail: now.mandatory ? 'option became required' : 'option is no longer required',
      });
    }
    if (!same(old.default, now.default)) {
      changes.push({ kind: 'breaking', path: at, detail: `default ${JSON.stringify(old.default)} → ${JSON.stringify(now.default)}` });
    }
    if (!same(old.choices, now.choices)) compareChoices(at, old.choices, now.choices, changes);
    if (old.description !== now.description || old.flags !== now.flags) {
      changes.push({ kind: 'docs', path: at, detail: 'flags/description text changed' });
    }
  }
  for (const now of after) {
    if (beforeKeys.has(keyOf(now))) continue;
    changes.push({
      kind: now.mandatory ? 'breaking' : 'additive',
      path: `${path} ${keyOf(now)}`,
      detail: now.mandatory ? 'added required option' : 'added option',
    });
  }
}

function compareArguments(path: string, before: ArgumentContract[], after: ArgumentContract[], changes: ContractChange[]): void {
  before.forEach((old, index) => {
    const at = `${path} <arg ${index + 1}: ${old.name}>`;
    const now = after[index];
    if (!now) {
      changes.push({ kind: 'breaking', path: at, detail: 'removed argument' });
      return;
    }
    if (old.required !== now.required) {
      changes.push({
        kind: now.required ? 'breaking' : 'additive',
        path: at,
        detail: now.required ? 'argument became required' : 'argument became optional',
      });
    }
    if (old.variadic !== now.variadic) changes.push({ kind: 'breaking', path: at, detail: `variadic ${old.variadic} → ${now.variadic}` });
    if (!same(old.default, now.default)) {
      changes.push({ kind: 'breaking', path: at, detail: `default ${JSON.stringify(old.default)} → ${JSON.stringify(now.default)}` });
    }
    if (!same(old.choices, now.choices)) compareChoices(at, old.choices, now.choices, changes);
    if (old.name !== now.name || old.description !== now.description) {
      changes.push({ kind: 'docs', path: at, detail: 'name/description text changed' });
    }
  });
  after.slice(before.length).forEach((now, offset) => {
    changes.push({
      kind: now.required ? 'breaking' : 'additive',
      path: `${path} <arg ${before.length + offset + 1}: ${now.name}>`,
      detail: now.required ? 'added required argument' : 'added optional argument',
    });
  });
}

/** Classifies every difference between two contracts as breaking, additive or documentation-only. */
export function compareContracts(before: CliContract, after: CliContract): ContractChange[] {
  const changes: ContractChange[] = [];
  if (before.bin !== after.bin) changes.push({ kind: 'breaking', path: 'bin', detail: `${before.bin} → ${after.bin}` });

  for (const [name, code] of Object.entries(before.exitCodes)) {
    const now = after.exitCodes[name];
    if (now === undefined) changes.push({ kind: 'breaking', path: `exitCodes.${name}`, detail: `removed exit code ${code}` });
    else if (now !== code) changes.push({ kind: 'breaking', path: `exitCodes.${name}`, detail: `exit code ${code} → ${now}` });
  }
  for (const [name, code] of Object.entries(after.exitCodes)) {
    if (!(name in before.exitCodes)) changes.push({ kind: 'additive', path: `exitCodes.${name}`, detail: `added exit code ${code}` });
  }

  compareOptions('bayaan', before.globalOptions, after.globalOptions, changes);
  if (!same(before.help, after.help)) changes.push({ kind: 'docs', path: 'bayaan --help', detail: 'help text changed' });

  const afterCommands = new Map(after.commands.map((command) => [command.name, command]));
  for (const old of before.commands) {
    const path = `bayaan ${old.name}`;
    const now = afterCommands.get(old.name);
    if (!now) {
      changes.push({ kind: 'breaking', path, detail: 'removed command' });
      continue;
    }
    compareArguments(path, old.arguments, now.arguments, changes);
    compareOptions(path, old.options, now.options, changes);
    compareSchemas(`${path} --json`, old.jsonResult, now.jsonResult, changes);
    if (old.description !== now.description) changes.push({ kind: 'docs', path, detail: 'description changed' });
    if (!same(old.help, now.help)) changes.push({ kind: 'docs', path: `${path} --help`, detail: 'help text changed' });
  }
  const beforeNames = new Set(before.commands.map((command) => command.name));
  for (const now of after.commands) {
    if (!beforeNames.has(now.name)) changes.push({ kind: 'additive', path: `bayaan ${now.name}`, detail: 'added command' });
  }
  compareSchemas('error --json', before.jsonError, after.jsonError, changes);
  return changes;
}

export function formatChanges(changes: ContractChange[], snapshotPath: string): string {
  const section = (kind: ChangeKind, title: string) => {
    const lines = changes.filter((change) => change.kind === kind).map((change) => `  - ${change.path}: ${change.detail}`);
    return lines.length > 0 ? [`${title}:`, ...lines, ''] : [];
  };
  const breaking = changes.some((change) => change.kind === 'breaking');
  return [
    `The public CLI contract no longer matches ${snapshotPath}.`,
    '',
    ...section('breaking', 'BREAKING changes (removed command/flag/field, changed default or exit code, newly required input)'),
    ...section('additive', 'Additive changes (backward compatible)'),
    ...section('docs', 'Documentation-only changes'),
    breaking
      ? 'This breaks scripts and agents that use bayaan. If it is intended, add a changeset that bumps `bayaan` by a MAJOR\n' +
        'version (`npm run changeset`, choose "major"), then run `npm run contract:update` and commit the snapshot.'
      : 'If this is intended, add a changeset (minor for additive changes, patch for docs only), run `npm run contract:update`\n' +
        'and commit the snapshot.',
  ].join('\n');
}
