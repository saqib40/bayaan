import { accessSync, constants, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { BayaanError } from '../errors.js';
import { createExec, type ExecFn } from '../ffmpeg/run.js';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export interface MatteCommandVars {
  input: string;
  output: string;
  width: number;
  height: number;
  fps: number | string;
}

/**
 * Tokenizes a command template honoring POSIX-style single quotes, double quotes, and backslash
 * escapes without invoking a shell. Rejects unclosed quotes.
 */
function tokenizeCommandTemplate(template: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < template.length && (template[i + 1] === '"' || template[i + 1] === '\\')) {
        current += template[++i]!;
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < template.length) {
      current += template[++i]!;
      inToken = true;
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    throw new BayaanError(`BAYAAN_MATTE_CMD has an unclosed ${quote === '"' ? 'double' : 'single'} quote.`);
  }
  if (inToken) tokens.push(current);
  return tokens;
}

/**
 * Splits a `BAYAAN_MATTE_CMD` template into argv tokens respecting quotes/escapes (including
 * `--flag="{input}"`) and substitutes `{input}`, `{output}`, `{width}`, `{height}`, and `{fps}`
 * in a single pass safely without invoking a shell.
 */
export function buildMatteCommandArgv(
  template: string,
  vars: MatteCommandVars,
): { command: string; args: string[] } {
  const trimmed = template.trim();
  if (!trimmed) throw new BayaanError('BAYAAN_MATTE_CMD is empty.');
  if (CONTROL_CHARS.test(trimmed)) {
    throw new BayaanError('BAYAAN_MATTE_CMD must not contain control characters.');
  }
  if (!trimmed.includes('{input}') || !trimmed.includes('{output}')) {
    throw new BayaanError('BAYAAN_MATTE_CMD must include both {input} and {output} placeholders.');
  }

  const rawTokens = tokenizeCommandTemplate(trimmed);
  const replacements: Record<string, string> = {
    input: vars.input,
    output: vars.output,
    width: String(vars.width),
    height: String(vars.height),
    fps: String(vars.fps),
  };
  const substituted = rawTokens.map((tok) =>
    tok.replace(/\{(input|output|width|height|fps)\}/g, (_, key: string) => replacements[key] ?? ''),
  );
  const [command, ...args] = substituted;
  if (!command) throw new BayaanError('BAYAAN_MATTE_CMD is empty.');
  return { command, args };
}

/** Selects a resolution-appropriate default downsample_ratio for Robust Video Matting ONNX models. */
export function recommendedRvmDownsample(width: number, height: number): number {
  const maxDim = Math.max(width, height);
  if (maxDim >= 3840) return 0.15;
  if (maxDim >= 1920) return 0.25;
  if (maxDim >= 1280) return 0.4;
  return 0.6;
}

/**
 * Self-contained Python runner for Apache-2.0 Robust Video Matting (RVM) ONNX models
 * (`rvm_mobilenetv3_fp32.onnx` or `rvm_resnet50_fp32.onnx`).
 * Requires only `onnxruntime` and `numpy` — pipes raw RGB24 frames from FFmpeg and raw grayscale
 * alpha matte frames back into FFmpeg so OpenCV is not required.
 */
export const RVM_ONNX_PYTHON_SCRIPT = `import argparse
import subprocess
import sys
import tempfile
import numpy as np
import onnxruntime as ort

def read_temp_text(fh):
    try:
        fh.seek(0)
        return fh.read().decode("utf-8", errors="replace").strip()
    except OSError:
        return ""

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--ffmpeg", required=True)
    p.add_argument("--model", required=True)
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--width", type=int, required=True)
    p.add_argument("--height", type=int, required=True)
    p.add_argument("--fps", required=True)
    p.add_argument("--downsample", type=float, required=True)
    p.add_argument("--crf", type=int, default=14)
    p.add_argument("--from-s", type=float, default=None)
    p.add_argument("--duration-s", type=float, default=None)
    p.add_argument("--feather", type=float, default=0.0)
    p.add_argument("--invert", action="store_true")
    args = p.parse_args()

    available = ort.get_available_providers()
    preferred = [
        prov for prov in ("CUDAExecutionProvider", "CoreMLExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider")
        if prov in available
    ] or available
    sess = ort.InferenceSession(args.model, providers=preferred)

    input_types = {inp.name: inp.type for inp in sess.get_inputs()}
    src_dtype = np.float16 if "float16" in input_types.get("src", "tensor(float)") else np.float32
    ds_dtype = np.float16 if "float16" in input_types.get("downsample_ratio", "tensor(float)") else np.float32
    rec = [np.zeros([1, 1, 1, 1], dtype=src_dtype) for _ in range(4)]
    downsample_ratio = np.array([args.downsample], dtype=ds_dtype)

    out_names = [out.name for out in sess.get_outputs()]
    wanted_outputs = ["pha", "r1o", "r2o", "r3o", "r4o"]
    fetch_names = wanted_outputs if all(name in out_names for name in wanted_outputs) else None

    dec_cmd = [args.ffmpeg, "-v", "error"]
    if args.from_s is not None and args.from_s >= 0:
        dec_cmd += ["-ss", str(args.from_s)]
    if args.duration_s is not None and args.duration_s > 0:
        dec_cmd += ["-t", str(args.duration_s)]
    dec_cmd += [
        "-i", args.input,
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{args.width}x{args.height}",
        "-r", str(args.fps),
        "-",
    ]

    vf_steps = []
    if args.feather > 0:
        vf_steps.append(f"gblur=sigma={args.feather}")
    if args.invert:
        vf_steps.append("negate")
    vf_steps.append("pad=ceil(iw/2)*2:ceil(ih/2)*2:0:0:black")
    vf_steps.append("scale=in_range=pc:out_range=pc,format=yuvj420p")

    enc_cmd = [
        args.ffmpeg, "-y", "-v", "error",
        "-f", "rawvideo",
        "-pix_fmt", "gray",
        "-s", f"{args.width}x{args.height}",
        "-r", str(args.fps),
        "-i", "-",
        "-vf", ",".join(vf_steps),
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", str(args.crf),
        "-color_range", "pc",
        "-x264-params", "fullrange=on",
        "-an",
        "-movflags", "+faststart",
        args.output,
    ]

    frame_bytes = args.width * args.height * 3
    frames = 0
    dec_terminated = False
    enc_broken = False

    with tempfile.TemporaryFile() as dec_err_file, tempfile.TemporaryFile() as enc_err_file:
        dec = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=dec_err_file)
        enc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=enc_err_file)
        try:
            assert dec.stdout is not None and enc.stdin is not None
            while True:
                raw = dec.stdout.read(frame_bytes)
                if not raw or len(raw) < frame_bytes:
                    break
                rgb = np.frombuffer(raw, dtype=np.uint8).reshape(args.height, args.width, 3)
                src = (rgb.astype(src_dtype) / src_dtype(255.0)).transpose(2, 0, 1)[None, ...]
                feeds = {
                    "src": src,
                    "r1i": rec[0],
                    "r2i": rec[1],
                    "r3i": rec[2],
                    "r4i": rec[3],
                    "downsample_ratio": downsample_ratio,
                }
                if fetch_names is not None:
                    pha, r1o, r2o, r3o, r4o = sess.run(fetch_names, feeds)
                else:
                    _, pha, r1o, r2o, r3o, r4o = sess.run(None, feeds)
                rec = [r1o, r2o, r3o, r4o]
                matte = np.clip(np.rint(pha[0, 0].astype(np.float32) * 255.0), 0, 255).astype(np.uint8)
                enc.stdin.write(matte.tobytes())
                frames += 1
            enc.stdin.close()
        except BrokenPipeError:
            enc_broken = True
        finally:
            if enc.stdin and not enc.stdin.closed:
                try:
                    enc.stdin.close()
                except OSError:
                    pass
            if dec.stdout and not dec.stdout.closed:
                try:
                    dec.stdout.close()
                except OSError:
                    pass
            if dec.poll() is None:
                dec_terminated = True
                dec.terminate()
            dec_rc = dec.wait()
            enc_rc = enc.wait()
            dec_err = read_temp_text(dec_err_file)
            enc_err = read_temp_text(enc_err_file)

    if enc_rc != 0:
        sys.stderr.write(f"ffmpeg encode failed ({enc_rc}): {enc_err}\\n")
        sys.exit(enc_rc)
    if dec_rc != 0 and not (dec_terminated and enc_broken):
        sys.stderr.write(f"ffmpeg decode failed ({dec_rc}): {dec_err}\\n")
        sys.exit(dec_rc)
    if frames == 0:
        sys.stderr.write("No video frames decoded from input.\\n")
        sys.exit(1)

if __name__ == "__main__":
    main()
`;

export const mattingReportSchema = z.object({
  customCmdSet: z.boolean(),
  customCmdError: z.string().nullable().optional(),
  rvmModelPath: z.string().nullable(),
  rvmModelFound: z.boolean(),
  pythonPath: z.string().nullable(),
  onnxRuntimeReady: z.boolean(),
});

export type MattingReport = z.infer<typeof mattingReportSchema>;

export interface MattingDetectDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  exec: ExecFn;
  timeoutMs: number;
}

function isExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
    if (platform !== 'win32') accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getPathEnv(env: Record<string, string | undefined>, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    return (key ? env[key] : '') ?? '';
  }
  return env.PATH ?? '';
}

function findPython(env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null {
  const override = env.BAYAAN_PYTHON?.trim();
  if (override) return isExecutable(override, platform) ? override : null;

  const pathEnv = getPathEnv(env, platform);
  const delimiter = platform === 'win32' ? ';' : ':';
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const names = platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python'];
  for (const rawDir of pathEnv.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const name of names) {
      const candidate = pathApi.join(dir, name);
      if (isExecutable(candidate, platform)) return candidate;
    }
  }
  return null;
}

/**
 * Probes Tier 2 subject matting readiness (`BAYAAN_MATTE_CMD`, `BAYAAN_RVM_MODEL`, `python3` + `onnxruntime`/`numpy`).
 * Only invokes python when `BAYAAN_RVM_MODEL` points to an existing `.onnx` file so `bayaan doctor` stays fast.
 */
export async function detectMattingCapabilities(
  overrides: Partial<MattingDetectDeps> = {},
): Promise<MattingReport> {
  const env = overrides.env ?? process.env;
  const platform = overrides.platform ?? process.platform;
  const exec = overrides.exec ?? createExec();
  const timeoutMs = overrides.timeoutMs ?? 4000;

  const rawCustomCmd = env.BAYAAN_MATTE_CMD?.trim();
  const customCmdSet = Boolean(rawCustomCmd);
  let customCmdError: string | null = null;
  if (rawCustomCmd) {
    try {
      buildMatteCommandArgv(rawCustomCmd, { input: 'in.mp4', output: 'out.mp4', width: 1920, height: 1080, fps: 30 });
    } catch (error) {
      customCmdError = (error as Error).message;
    }
  }

  const rawModel = env.BAYAAN_RVM_MODEL?.trim() || null;
  let rvmModelFound = false;
  if (rawModel) {
    try {
      rvmModelFound = statSync(rawModel).isFile() && rawModel.toLowerCase().endsWith('.onnx');
    } catch {
      rvmModelFound = false;
    }
  }

  const pythonPath = findPython(env, platform);
  let onnxRuntimeReady = false;
  if (pythonPath && rvmModelFound) {
    try {
      const res = await exec(pythonPath, ['-c', 'import onnxruntime, numpy'], {
        timeout: timeoutMs,
        env,
      });
      onnxRuntimeReady = res.exitCode === 0;
    } catch {
      onnxRuntimeReady = false;
    }
  }

  return mattingReportSchema.parse({
    customCmdSet,
    customCmdError,
    rvmModelPath: rawModel,
    rvmModelFound,
    pythonPath,
    onnxRuntimeReady,
  });
}
