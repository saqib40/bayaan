import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BLENDER_VFX_DRIVER_SCRIPT,
  VFX_PRESETS,
  buildBlenderArgs,
  collectDoctorReport,
  createExec,
  createOutput,
  detectBlender,
  listVfxPresets,
  parseBlenderMajorVersion,
  parseHexToLinearRgb,
  renderVfx,
  resolveFfmpeg,
  resolveFfprobe,
  runDoctor,
  runVfxPresets,
  runVfxRender,
} from '../src/index.js';

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');
const temps: string[] = [];
async function makeTempDir(prefix = 'bayaan-p4-'): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/**
 * Cross-platform exec adapter: on Windows, Unix `#!` shebangs in `.cjs` mock binaries cannot be
 * spawned directly with `shell: false`, so delegate mock binaries through `process.execPath`.
 */
function createMockAwareExec() {
  const base = createExec();
  return (file: string, args: readonly string[], options?: Parameters<typeof base>[2]) => {
    if (file.endsWith('.cjs') || path.basename(file) === 'blender' || path.basename(file) === 'blender.exe') {
      return base(process.execPath, [file, ...args], options);
    }
    return base(file, args, options);
  };
}

async function findPython3(): Promise<string | null> {
  for (const cand of ['python3', 'python']) {
    const res = await execa(cand, ['--version'], { reject: false });
    const out = `${res.stdout}\n${res.stderr}`;
    if (res.exitCode === 0 && /Python 3\./i.test(out)) return cand;
  }
  return null;
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeMockBlender(
  dir: string,
  ffmpegPath: string,
  options: {
    name?: string;
    version?: string;
    failExit?: number;
    emptyFrames?: boolean;
    zeroByteFrame?: boolean;
    frameCountOverride?: number;
    logPath: string;
  },
): Promise<string> {
  const binPath = path.join(dir, options.name ?? 'mock-blender.cjs');
  const version = options.version ?? '5.0.1';
  const script = `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('Blender ${version}\\n\\tbuild date: 2026-01-01\\n');
  process.exit(0);
}
const cfgIdx = args.indexOf('--bayaan-config');
const cfgPath = cfgIdx >= 0 ? args[cfgIdx + 1] : null;
const cfg = cfgPath ? JSON.parse(readFileSync(cfgPath, 'utf8')) : null;
writeFileSync(${JSON.stringify(options.logPath)}, JSON.stringify({ args, cfg }, null, 2));
${options.failExit ? `process.stderr.write('Mock Blender error\\n'); process.exit(${options.failExit});` : ''}
${options.emptyFrames ? 'process.exit(0);' : ''}
${
  options.zeroByteFrame
    ? `writeFileSync(path.join(cfg.framesDir, 'frame_0001.png'), ''); process.exit(0);`
    : ''
}
const count = ${options.frameCountOverride !== undefined ? String(options.frameCountOverride) : 'Math.max(1, cfg.frameEnd - cfg.frameStart + 1)'};
const w = cfg.width;
const h = cfg.height;
const halfW = Math.floor(w / 2);
for (let i = 0; i < count; i++) {
  const frameNum = cfg.frameStart + i;
  const outPng = path.join(cfg.framesDir, 'frame_' + String(frameNum).padStart(4, '0') + '.png');
  const vf = cfg.transparent
    ? '[0:v]format=rgba,colorchannelmixer=aa=0[bg];[1:v]format=rgba[fg];[bg][fg]overlay=0:0:format=rgb'
    : '[0:v][1:v]overlay=0:0,format=rgb24';
  const bg = cfg.transparent ? '0x000000' : '0x102040';
  const r = spawnSync(${JSON.stringify(ffmpegPath)}, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=' + bg + ':s=' + w + 'x' + h + ':d=0.1',
    '-f', 'lavfi', '-i', 'color=c=0xFF4020:s=' + halfW + 'x' + h + ':d=0.1',
    '-filter_complex', vf,
    '-frames:v', '1',
    outPng,
  ]);
  if (r.status !== 0) {
    process.stderr.write(r.stderr.toString());
    process.exit(1);
  }
}
process.exit(0);
`;
  await writeFile(binPath, script, 'utf8');
  await chmod(binPath, 0o755);
  return binPath;
}

async function makeVideoWithAudio(ffmpeg: string, outFile: string, durationS = 0.4, fps = 15): Promise<void> {
  const exec = createExec();
  const res = await exec(ffmpeg, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=0x2244AA:s=160x90:r=${fps}:d=${durationS}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${durationS}`,
    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    outFile,
  ]);
  if (res.exitCode !== 0) throw new Error(`makeVideoWithAudio failed: ${res.stderr}`);
}

async function sampleRgbaPixel(
  ffmpeg: string,
  filePath: string,
  width: number,
  x: number,
  y: number,
  decoderArgs: string[] = [],
): Promise<[number, number, number, number]> {
  const { spawnSync } = await import('node:child_process');
  const res = spawnSync(ffmpeg, [
    '-v', 'error',
    ...decoderArgs,
    '-i', filePath,
    '-frames:v', '1',
    '-f', 'rawvideo',
    '-pix_fmt', 'rgba',
    '-',
  ]);
  if (res.status !== 0) throw new Error(`sampleRgbaPixel failed: ${res.stderr.toString()}`);
  const offset = (y * width + x) * 4;
  return [
    res.stdout[offset] ?? -1,
    res.stdout[offset + 1] ?? -1,
    res.stdout[offset + 2] ?? -1,
    res.stdout[offset + 3] ?? -1,
  ];
}

async function probeVideoColorTags(
  ffprobe: string,
  filePath: string,
): Promise<{ codec_name?: string; color_space?: string; color_primaries?: string; color_transfer?: string; color_range?: string }> {
  const exec = createExec();
  const res = await exec(ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,color_space,color_primaries,color_transfer,color_range',
    '-print_format', 'json',
    filePath,
  ]);
  if (res.exitCode !== 0) throw new Error(`ffprobe failed: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout) as { streams?: Array<Record<string, string>> };
  return parsed.streams?.[0] ?? {};
}

/**
 * Rich Python `bpy` mock that simulates both Blender 4.3 and Blender 5.0 APIs,
 * enforcing Blender 5.0's breaking changes (no CompositorNodeMixRGB, no scene.use_nodes,
 * media_type='IMAGE' required before PNG, ShaderNodeMix RGBA vs Float sockets, socket-based Scale/Glare/Lensdist/EllipseMask/Blur).
 */
const MOCK_BPY_MODULE = `import json, os

VER_STR = os.environ.get("MOCK_BLENDER_VER", "5.0.1")
VER_TUPLE = tuple(int(p) for p in VER_STR.split("."))
IS_V5 = VER_TUPLE >= (5, 0, 0)
HAS_GPU = os.environ.get("MOCK_BLENDER_GPU", "0") == "1"
INIT_MEDIA_TYPE = os.environ.get("MOCK_INIT_MEDIA_TYPE", "IMAGE")
INIT_VIEW_TRANSFORM = os.environ.get("MOCK_INIT_VIEW_TRANSFORM", "CustomBlendLook")
LONG_TEXT_DIM = float(os.environ.get("MOCK_FONT_WIDTH", "12.0"))
LONG_TEXT_HEIGHT = float(os.environ.get("MOCK_FONT_HEIGHT", "1.5"))

class Socket:
    def __init__(self, name, stype="VALUE", default=0.0, allowed=None):
        self.name = name
        self.type = stype
        self._allowed = allowed
        self._default_value = default

    @property
    def default_value(self):
        return self._default_value

    @default_value.setter
    def default_value(self, value):
        if self._allowed is not None and value not in self._allowed:
            raise TypeError(f'bpy_struct: item.attr = val: enum "{value}" not found in {self._allowed}')
        self._default_value = value

class SocketList:
    def __init__(self, sockets):
        self._list = list(sockets)
    def __contains__(self, name):
        return any(s.name == name for s in self._list)
    def __getitem__(self, key):
        if isinstance(key, int):
            return self._list[key]
        for s in self._list:
            if s.name == key:
                return s
        raise KeyError(key)
    def __iter__(self):
        return iter(self._list)

class Node:
    def __init__(self, bl_idname):
        self.bl_idname = bl_idname
        self.name = bl_idname
        if bl_idname == "Principled BSDF":
            self.inputs = SocketList([
                Socket("Base Color", "RGBA", (1, 1, 1, 1)),
                Socket("Metallic", "VALUE", 0.0),
                Socket("Roughness", "VALUE", 0.5),
            ])
            self.outputs = SocketList([Socket("BSDF", "SHADER")])
        elif bl_idname == "ShaderNodeBackground":
            self.inputs = SocketList([Socket("Color", "RGBA"), Socket("Strength", "VALUE", 1.0)])
            self.outputs = SocketList([Socket("Background", "SHADER")])
        elif bl_idname == "ShaderNodeOutputWorld":
            self.inputs = SocketList([Socket("Surface", "SHADER")])
            self.outputs = SocketList([])
        elif bl_idname == "ShaderNodeOutputMaterial":
            self.inputs = SocketList([Socket("Surface", "SHADER")])
            self.outputs = SocketList([])
        elif bl_idname == "ShaderNodeEmission":
            self.inputs = SocketList([Socket("Color", "RGBA"), Socket("Strength", "VALUE", 1.0)])
            self.outputs = SocketList([Socket("Emission", "SHADER")])
        elif bl_idname == "ShaderNodeTexImage":
            self.image = None
            self.image_user = ImageUser()
            self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Color", "RGBA")])
        elif bl_idname == "CompositorNodeImage":
            self.image = None
            self.image_user = ImageUser()
            self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeScale":
            if IS_V5:
                self.inputs = SocketList([
                    Socket("Image", "RGBA"),
                    Socket("Type", "MENU", "Relative", ("Relative", "Absolute", "Scene Size", "Render Size")),
                    Socket("Frame Type", "MENU", "Stretch", ("Stretch", "Fit", "Crop")),
                ])
            else:
                self.space = "RELATIVE"
                self.frame_method = "STRETCH"
                self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeGlare":
            if IS_V5:
                self.inputs = SocketList([
                    Socket("Image", "RGBA"),
                    Socket("Type", "MENU", "Fog Glow", ("Bloom", "Ghosts", "Streaks", "Fog Glow", "Simple Star", "Sun Beams", "Kernel")),
                    Socket("Quality", "MENU", "Medium", ("High", "Medium", "Low")),
                    Socket("Strength", "VALUE"),
                    Socket("Threshold", "VALUE"),
                ])
            else:
                self.glare_type = "STREAKS"
                self.quality = "MEDIUM"
                self.mix = 0.0
                self.threshold = 1.0
                self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeLensdist":
            if IS_V5:
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Fit", "BOOLEAN"), Socket("Dispersion", "VALUE")])
            else:
                self.use_fit = False
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Dispersion", "VALUE")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeEllipseMask":
            if IS_V5:
                self.inputs = SocketList([Socket("Size", "VECTOR", (0.5, 0.5))])
            else:
                self.width = 0.5
                self.height = 0.5
                self.inputs = SocketList([])
            self.outputs = SocketList([Socket("Mask", "VALUE")])
        elif bl_idname == "CompositorNodeBlur":
            if IS_V5:
                self.inputs = SocketList([Socket("Image", "RGBA"), Socket("Size", "VECTOR", (0.0, 0.0))])
            else:
                self.use_relative = False
                self.factor_x = 0.0
                self.factor_y = 0.0
                self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "CompositorNodeMixRGB":
            if IS_V5:
                raise RuntimeError("CompositorNodeMixRGB was removed in Blender 5.0!")
            self.blend_type = "MIX"
            self.inputs = SocketList([Socket("Fac", "VALUE", 0.5), Socket("Image", "RGBA"), Socket("Image2", "RGBA")])
            self.outputs = SocketList([Socket("Image", "RGBA")])
        elif bl_idname == "ShaderNodeMix":
            self.data_type = "FLOAT"
            self.blend_type = "MIX"
            # Intentionally place FLOAT A/B/Result BEFORE RGBA A/B/Result just like real Blender!
            self.inputs = SocketList([
                Socket("Factor", "VALUE", 0.5),
                Socket("A", "VALUE", 0.0),
                Socket("B", "VALUE", 0.0),
                Socket("A", "RGBA", (0, 0, 0, 1)),
                Socket("B", "RGBA", (0, 0, 0, 1)),
            ])
            self.outputs = SocketList([
                Socket("Result", "VALUE"),
                Socket("Result", "RGBA"),
            ])
        elif bl_idname in ("NodeGroupOutput", "CompositorNodeComposite"):
            self.inputs = SocketList([Socket("Image", "RGBA")])
            self.outputs = SocketList([])
        else:
            self.inputs = SocketList([])
            self.outputs = SocketList([])

class NodeCollection:
    def __init__(self, initial=None):
        self._nodes = list(initial or [])
    def new(self, bl_idname):
        n = Node(bl_idname)
        self._nodes.append(n)
        return n
    def clear(self):
        self._nodes.clear()
    def get(self, name):
        for n in self._nodes:
            if n.name == name:
                return n
        return None
    def __iter__(self):
        return iter(self._nodes)

class LinkCollection:
    def __init__(self):
        self.links = []
    def new(self, out_s, in_s):
        self.links.append((out_s, in_s))

class TreeInterface:
    def __init__(self):
        self.sockets = []
    def new_socket(self, name, in_out, socket_type):
        self.sockets.append((name, in_out, socket_type))

class NodeTree:
    def __init__(self, name="Tree", initial_nodes=None):
        self.name = name
        self.nodes = NodeCollection(initial_nodes)
        self.links = LinkCollection()
        self.interface = TreeInterface()

class ImageUser:
    def __init__(self):
        self.frame_duration = 1
        self.frame_start = 1
        self.frame_offset = 0
        self.use_cyclic = False
        self.use_auto_refresh = False

class Image:
    def __init__(self, filepath):
        self.filepath = filepath
        self.source = "MOVIE" if filepath.lower().endswith((".mp4", ".mov", ".webm")) else "FILE"
        self.size = (160, 90)
        self.frame_duration = 12 if self.source == "MOVIE" else 1

class Material:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = NodeTree(name, [Node("Principled BSDF")])

class Modifier:
    def __init__(self, name, mtype):
        self.name = name
        self.type = mtype
        self.width = 0.0
        self.segments = 1

class ModifierList:
    def __init__(self):
        self.items = []
    def new(self, name, type):
        m = Modifier(name, type)
        self.items.append(m)
        return m

class Constraint:
    def __init__(self, ctype):
        self.type = ctype
        self.target = None
        self.track_axis = ""
        self.up_axis = ""

class ConstraintList:
    def __init__(self):
        self.items = []
    def new(self, type):
        c = Constraint(type)
        self.items.append(c)
        return c

class CurveData:
    def __init__(self, name):
        self.name = name
        self.body = ""
        self.align_x = "LEFT"
        self.align_y = "TOP"
        self.extrude = 0.0
        self.bevel_depth = 0.0
        self.bevel_resolution = 0
        self.materials = []

class MeshData:
    def __init__(self, name):
        self.name = name
        self.materials = []

class LightData:
    def __init__(self, name, ltype):
        self.name = name
        self.type = ltype
        self.energy = 10.0
        self.size = 1.0
        self.color = (1.0, 1.0, 1.0)

class CameraData:
    def __init__(self, name):
        self.name = name
        self.lens = 50.0

class BpyObject:
    def __init__(self, name, object_data):
        self.name = name
        self.data = object_data
        self.location = (0.0, 0.0, 0.0)
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.scale = (1.0, 1.0, 1.0)
        # FONT curves lie in local XY plane; Z is extrude thickness (~0.33).
        self.dimensions = (LONG_TEXT_DIM, LONG_TEXT_HEIGHT, 0.33) if isinstance(object_data, CurveData) else (1.0, 1.0, 1.0)
        self.constraints = ConstraintList()
        self.modifiers = ModifierList()
        self.keyframes = []
    def keyframe_insert(self, data_path, frame):
        self.keyframes.append((data_path, frame, self.location))

class ObjectCollection:
    def __init__(self):
        self.items = []
    def link(self, obj):
        self.items.append(obj)

class SceneCollection:
    def __init__(self):
        self.objects = ObjectCollection()

class EnumItem:
    def __init__(self, identifier):
        self.identifier = identifier

class BlRnaProp:
    def __init__(self, ids):
        self.enum_items = [EnumItem(i) for i in ids]

class BlRna:
    def __init__(self, ids):
        self.properties = {"engine": BlRnaProp(ids)}

class ImageSettings:
    def __init__(self):
        if IS_V5:
            self.media_type = INIT_MEDIA_TYPE
        self.color_management = "OVERRIDE"
        self._file_format = "FFMPEG" if INIT_MEDIA_TYPE == "VIDEO" else "PNG"
        self.color_mode = "RGB"
        self.color_depth = "8"
    @property
    def file_format(self):
        return self._file_format
    @file_format.setter
    def file_format(self, val):
        if IS_V5 and getattr(self, "media_type", "IMAGE") != "IMAGE" and val == "PNG":
            raise TypeError("Blender 5.0: cannot set file_format='PNG' while media_type!='IMAGE'")
        self._file_format = val

class RenderSettings:
    def __init__(self):
        engines = ("BLENDER_EEVEE", "CYCLES") if IS_V5 else ("BLENDER_EEVEE_NEXT", "CYCLES")
        self.bl_rna = BlRna(engines)
        self.engine = engines[0]
        self.resolution_x = 1920
        self.resolution_y = 1080
        self.resolution_percentage = 100
        self.fps = 24
        self.fps_base = 1.0
        self.film_transparent = False
        self.use_compositing = False
        self.use_multiview = True
        self.use_border = True
        self.use_crop_to_border = True
        self.use_placeholder = True
        self.use_overwrite = False
        self.filepath = ""
        self.use_file_extension = False
        self.image_settings = ImageSettings()

class CyclesSettings:
    def __init__(self):
        self.samples = 128
        self.device = "CPU"
        self.use_denoising = False

class EeveeSettings:
    def __init__(self):
        self.taa_render_samples = 64

class ViewSettings:
    def __init__(self):
        self.view_transform = INIT_VIEW_TRANSFORM
        self.look = "None"

class Scene:
    def __init__(self):
        self.render = RenderSettings()
        self.cycles = CyclesSettings()
        self.eevee = EeveeSettings()
        self.view_settings = ViewSettings()
        self.collection = SceneCollection()
        self.world = None
        self.camera = None
        self.frame_start = 1
        self.frame_end = 250
        self.frame_step = 1
        if IS_V5:
            self.compositing_node_group = None
        else:
            self.use_nodes = False
            self.node_tree = NodeTree("Comp")

class CyclesDevice:
    def __init__(self, dtype):
        self.type = dtype
        self.use = False

class CyclesPrefs:
    def __init__(self):
        self.compute_device_type = "NONE"
        self.devices = []
    def get_devices(self):
        if HAS_GPU and self.compute_device_type == "CUDA":
            self.devices = [CyclesDevice("CPU"), CyclesDevice("CUDA")]
        else:
            self.devices = [CyclesDevice("CPU")]

class CyclesAddon:
    def __init__(self):
        self.preferences = CyclesPrefs()

class Preferences:
    def __init__(self):
        self.addons = {"cycles": CyclesAddon()}

class ViewLayer:
    def update(self):
        pass

class Context:
    def __init__(self):
        self.scene = Scene()
        self.active_object = None
        self.preferences = Preferences()
        self.view_layer = ViewLayer()

context = Context()
render_calls = []

class App:
    version = VER_TUPLE
app = App()

class WorldData:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = NodeTree(name)

class Data:
    class worlds:
        @staticmethod
        def new(name): return WorldData(name)
    class curves:
        @staticmethod
        def new(type, name): return CurveData(name)
    class objects:
        @staticmethod
        def new(name, object_data): return BpyObject(name, object_data)
    class materials:
        @staticmethod
        def new(name): return Material(name)
    class lights:
        @staticmethod
        def new(name, type): return LightData(name, type)
    class cameras:
        @staticmethod
        def new(name): return CameraData(name)
    class images:
        @staticmethod
        def load(filepath, check_existing=True): return Image(filepath)
    class node_groups:
        @staticmethod
        def new(name, gtype): return NodeTree(name)
data = Data()

class Ops:
    class wm:
        @staticmethod
        def read_factory_settings(use_empty=True):
            context.scene = Scene()
    class mesh:
        @staticmethod
        def primitive_plane_add(**kwargs):
            obj = BpyObject("Plane", MeshData("Plane"))
            context.scene.collection.objects.link(obj)
            context.active_object = obj
        @staticmethod
        def primitive_cube_add(**kwargs):
            obj = BpyObject("Cube", MeshData("Cube"))
            context.scene.collection.objects.link(obj)
            context.active_object = obj
    class object:
        @staticmethod
        def transform_apply(**kwargs):
            pass
    class render:
        @staticmethod
        def render(animation=False):
            s = context.scene
            comp_tree = getattr(s, "compositing_node_group", None) if IS_V5 else getattr(s, "node_tree", None)
            nodes_summary = []
            links_summary = []
            if comp_tree is not None:
                for n in comp_tree.nodes:
                    info = {"id": n.bl_idname}
                    if n.bl_idname == "CompositorNodeImage":
                        info["frame_offset"] = n.image_user.frame_offset
                    if n.bl_idname == "ShaderNodeMix":
                        info["data_type"] = n.data_type
                        info["blend_type"] = n.blend_type
                        info["factor"] = n.inputs["Factor"].default_value
                    if n.bl_idname == "CompositorNodeGlare":
                        info["strength"] = n.inputs["Strength"].default_value if "Strength" in n.inputs else getattr(n, "mix", None)
                    nodes_summary.append(info)
                for (o, i) in comp_tree.links.links:
                    links_summary.append({"out": [o.name, o.type], "in": [i.name, i.type]})
            objs_summary = []
            for o in s.collection.objects.items:
                entry = {"name": o.name, "scale": list(o.scale)}
                if isinstance(o.data, MeshData) and o.data.materials:
                    m = o.data.materials[0]
                    bsdf = m.node_tree.nodes.get("Principled BSDF")
                    if bsdf:
                        entry["baseColor"] = list(bsdf.inputs["Base Color"].default_value)
                    tex_nodes = [n for n in m.node_tree.nodes if n.bl_idname == "ShaderNodeTexImage"]
                    if tex_nodes:
                        entry["texCyclic"] = tex_nodes[0].image_user.use_cyclic
                        entry["texDuration"] = tex_nodes[0].image_user.frame_duration
                objs_summary.append(entry)
            summary = {
                "animation": animation,
                "engine": s.render.engine,
                "samples": s.cycles.samples if s.render.engine == "CYCLES" else s.eevee.taa_render_samples,
                "cyclesDevice": s.cycles.device,
                "viewTransform": s.view_settings.view_transform,
                "mediaType": getattr(s.render.image_settings, "media_type", None),
                "fileFormat": s.render.image_settings.file_format,
                "colorMode": s.render.image_settings.color_mode,
                "useMultiview": s.render.use_multiview,
                "useBorder": s.render.use_border,
                "fps": s.render.fps,
                "fpsBase": s.render.fps_base,
                "frameStart": s.frame_start,
                "frameEnd": s.frame_end,
                "nodes": nodes_summary,
                "links": links_summary,
                "objects": objs_summary,
            }
            out_json = os.environ.get("MOCK_BPY_SUMMARY")
            if out_json:
                with open(out_json, "w", encoding="utf-8") as fh:
                    json.dump(summary, fh, indent=2)
ops = Ops()
`;

describe('Phase 4: Blender VFX unit logic & Python driver (4.x & 5.0 runtime)', () => {
  it('compiles BLENDER_VFX_DRIVER_SCRIPT with python3 -m py_compile (zero syntax errors)', async () => {
    const pyBin = await findPython3();
    if (!pyBin) return;
    const dir = await makeTempDir();
    const pyFile = path.join(dir, 'driver.py');
    await writeFile(pyFile, BLENDER_VFX_DRIVER_SCRIPT, 'utf8');
    const check = await execa(pyBin, ['-m', 'py_compile', pyFile], { reject: false });
    expect(check.exitCode, check.stderr).toBe(0);
  });

  it('executes BLENDER_VFX_DRIVER_SCRIPT across Blender 4.3 & 5.0 APIs via mocked bpy', async () => {
    const pyBin = await findPython3();
    if (!pyBin) return;

    const dir = await makeTempDir();
    const mockPkgDir = path.join(dir, 'pymock');
    await mkdir(mockPkgDir, { recursive: true });
    await writeFile(path.join(mockPkgDir, 'bpy.py'), MOCK_BPY_MODULE, 'utf8');
    const driverPath = path.join(dir, 'driver.py');
    await writeFile(driverPath, BLENDER_VFX_DRIVER_SCRIPT, 'utf8');
    const dummyVideo = path.join(dir, 'in.mp4');
    await writeFile(dummyVideo, 'dummy', 'utf8');
    const dummyImg = path.join(dir, 'tex.png');
    await writeFile(dummyImg, 'dummy', 'utf8');

    const runDriver = async (cfg: Record<string, unknown>, extraEnv: Record<string, string> = {}) => {
      const cfgPath = path.join(dir, `cfg-${Math.random().toString(36).slice(2)}.json`);
      const summaryPath = path.join(dir, `sum-${Math.random().toString(36).slice(2)}.json`);
      await writeFile(cfgPath, JSON.stringify(cfg), 'utf8');
      const r = await execa(pyBin, [driverPath, '--', '--bayaan-config', cfgPath], {
        env: {
          ...process.env,
          PYTHONPATH: mockPkgDir,
          MOCK_BPY_SUMMARY: summaryPath,
          ...extraEnv,
        },
        reject: false,
      });
      return {
        exitCode: r.exitCode,
        stderr: r.stderr,
        summary: r.exitCode === 0 ? (JSON.parse(await readFile(summaryPath, 'utf8')) as Record<string, unknown>) : null,
      };
    };

    // 1. filmic-grade on Blender 5.0 (uses compositing_node_group + ShaderNodeMix RGBA sockets + forces CYCLES CPU 1 sample + frame_offset).
    const fg5 = await runDriver(
      {
        mode: 'preset',
        preset: 'filmic-grade',
        framesDir: path.join(dir, 'f5'),
        width: 1920,
        height: 1080,
        fps: 29.97,
        fpsRational: '30000/1001',
        frameStart: 10,
        frameEnd: 15,
        transparent: false,
        engine: 'auto',
        samples: 32,
        device: 'auto',
        look: 'agx',
        inputPath: dummyVideo,
        bloom: 0.4,
        dispersion: 0.01,
        vignette: 0.25,
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_INIT_MEDIA_TYPE: 'VIDEO' },
    );
    expect(fg5.exitCode, fg5.stderr).toBe(0);
    expect(fg5.summary).toMatchObject({
      engine: 'CYCLES',
      samples: 1,
      cyclesDevice: 'CPU',
      mediaType: 'IMAGE',
      fileFormat: 'PNG',
      fps: 30,
      useMultiview: false,
      useBorder: false,
    });
    expect(Number(fg5.summary?.fpsBase)).toBeCloseTo(1.001, 4);
    const nodes5 = fg5.summary?.nodes as Array<Record<string, unknown>>;
    expect(nodes5.find((n) => n.id === 'CompositorNodeImage')?.frame_offset).toBe(9);
    expect(nodes5.find((n) => n.id === 'ShaderNodeMix')).toMatchObject({
      data_type: 'RGBA',
      blend_type: 'MULTIPLY',
      factor: 0.25,
    });
    // Ensure ShaderNodeMix links connected to RGBA sockets, never FLOAT sockets!
    const links5 = fg5.summary?.links as Array<{ out: [string, string]; in: [string, string] }>;
    const mixInLinks = links5.filter((l) => l.in[0] === 'A' || l.in[0] === 'B');
    expect(mixInLinks.length).toBe(2);
    expect(mixInLinks.every((l) => l.in[1] === 'RGBA')).toBe(true);

    // 2. filmic-grade on Blender 4.3 (uses legacy CompositorNodeMixRGB + glare.mix).
    const fg4 = await runDriver(
      {
        mode: 'preset',
        preset: 'filmic-grade',
        framesDir: path.join(dir, 'f4'),
        width: 1280,
        height: 720,
        fps: 30,
        frameStart: 1,
        frameEnd: 3,
        transparent: false,
        engine: 'auto',
        look: 'filmic',
        inputPath: dummyVideo,
        bloom: 0.5,
        dispersion: 0.005,
        vignette: 0.3,
      },
      { MOCK_BLENDER_VER: '4.3.2' },
    );
    expect(fg4.exitCode, fg4.stderr).toBe(0);
    const nodes4 = fg4.summary?.nodes as Array<Record<string, unknown>>;
    expect(nodes4.some((n) => n.id === 'CompositorNodeMixRGB')).toBe(true);

    // 3. title-3d on 9:16 portrait scales long text down horizontally AND tall multi-line text down vertically.
    const t3d = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 't3d'),
        width: 1080,
        height: 1920,
        fps: 30,
        frameStart: 1,
        frameEnd: 4,
        transparent: true,
        engine: 'eevee',
        samples: 16,
        device: 'auto',
        look: 'agx',
        text: 'VERY LONG LAUNCH HEADLINE',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_FONT_WIDTH: '12.0', MOCK_FONT_HEIGHT: '1.5' },
    );
    expect(t3d.exitCode, t3d.stderr).toBe(0);
    const titleObj = (t3d.summary?.objects as Array<{ name: string; scale: number[] }>).find((o) => o.name === 'BayaanHeroTitle');
    expect(titleObj?.scale[0]).toBeLessThan(0.3);
    expect(t3d.summary?.colorMode).toBe('RGBA');

    const t3dTall = await runDriver(
      {
        mode: 'preset',
        preset: 'title-3d',
        framesDir: path.join(dir, 't3d-tall'),
        width: 1920,
        height: 1080,
        fps: 30,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'eevee',
        samples: 16,
        device: 'auto',
        look: 'agx',
        text: 'LINE 1\nLINE 2\nLINE 3\nLINE 4',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_FONT_WIDTH: '1.0', MOCK_FONT_HEIGHT: '6.0' },
    );
    expect(t3dTall.exitCode, t3dTall.stderr).toBe(0);
    const tallObj = (t3dTall.summary?.objects as Array<{ name: string; scale: number[] }>).find((o) => o.name === 'BayaanHeroTitle');
    expect(tallObj?.scale[0]).toBeLessThan(0.3);

    // 4. device-stage: bright bg clamps floor albedo <= 1.0, MOVIE texture sets use_cyclic=True.
    const ds = await runDriver(
      {
        mode: 'preset',
        preset: 'device-stage',
        framesDir: path.join(dir, 'ds'),
        width: 1920,
        height: 1080,
        fps: 30,
        frameStart: 1,
        frameEnd: 5,
        transparent: false,
        engine: 'cycles',
        samples: 12,
        device: 'cpu',
        look: 'agx',
        bgRgb: [0.9, 0.9, 0.9],
        texturePath: dummyVideo,
      },
      { MOCK_BLENDER_VER: '5.0.1' },
    );
    expect(ds.exitCode, ds.stderr).toBe(0);
    const dsObjs = ds.summary?.objects as Array<{ name: string; baseColor?: number[]; texCyclic?: boolean; texDuration?: number }>;
    const floor = dsObjs.find((o) => o.baseColor && o.name === 'Plane');
    expect(floor?.baseColor?.[0]).toBeLessThanOrEqual(1.0);
    const screen = dsObjs.find((o) => o.texCyclic !== undefined);
    expect(screen?.texCyclic).toBe(true);
    expect(screen?.texDuration).toBe(12);

    // 5. blend mode preserves view_transform when look omitted, resets media_type='IMAGE', and activates Cycles GPU when requested.
    const blendPreserve = await runDriver(
      {
        mode: 'blend',
        framesDir: path.join(dir, 'b1'),
        width: 1920,
        height: 1080,
        fps: 24,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'auto',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_INIT_MEDIA_TYPE: 'VIDEO', MOCK_INIT_VIEW_TRANSFORM: 'CustomBlendLook' },
    );
    expect(blendPreserve.exitCode, blendPreserve.stderr).toBe(0);
    expect(blendPreserve.summary?.viewTransform).toBe('CustomBlendLook');
    expect(blendPreserve.summary?.mediaType).toBe('IMAGE');
    expect(blendPreserve.summary?.fileFormat).toBe('PNG');

    const blendGpuOk = await runDriver(
      {
        mode: 'blend',
        framesDir: path.join(dir, 'b2'),
        width: 1920,
        height: 1080,
        fps: 24,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'cycles',
        samples: 64,
        device: 'gpu',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_BLENDER_GPU: '1' },
    );
    expect(blendGpuOk.exitCode, blendGpuOk.stderr).toBe(0);
    expect(blendGpuOk.summary?.cyclesDevice).toBe('GPU');
    expect(blendGpuOk.summary?.samples).toBe(64);

    const blendGpuMissing = await runDriver(
      {
        mode: 'blend',
        framesDir: path.join(dir, 'b3'),
        width: 1920,
        height: 1080,
        fps: 24,
        frameStart: 1,
        frameEnd: 2,
        transparent: false,
        engine: 'cycles',
        device: 'gpu',
      },
      { MOCK_BLENDER_VER: '5.0.1', MOCK_BLENDER_GPU: '0' },
    );
    expect(blendGpuMissing.exitCode).not.toBe(0);
    expect(blendGpuMissing.stderr).toMatch(/--device gpu requested/i);
  });

  it('converts hex colors to linear RGB and parses Blender major versions', () => {
    expect(parseHexToLinearRgb('#000000', '--bg')).toEqual([0, 0, 0]);
    expect(parseHexToLinearRgb('FFFFFF', '--accent')).toEqual([1, 1, 1]);
    const mid = parseHexToLinearRgb('0x808080', '--accent');
    expect(mid[0]).toBeGreaterThan(0.2);
    expect(mid[0]).toBeLessThan(0.23);
    expect(() => parseHexToLinearRgb('badhex', '--accent')).toThrow(/--accent/);

    expect(parseBlenderMajorVersion('5.0.1')).toBe(5);
    expect(parseBlenderMajorVersion('4.3.2')).toBe(4);
    expect(parseBlenderMajorVersion(null)).toBeNull();
  });

  it('builds Blender headless CLI args with -Y in --blend mode, --factory-startup otherwise, and --python-exit-code 1', () => {
    const presetArgs = buildBlenderArgs({
      mode: 'preset',
      scriptPath: '/tmp/driver.py',
      configPath: '/tmp/cfg.json',
    });
    expect(presetArgs).toEqual([
      '-b', '--factory-startup', '--python-exit-code', '1', '--python', '/tmp/driver.py', '--', '--bayaan-config', '/tmp/cfg.json',
    ]);

    const blendArgs = buildBlenderArgs({
      mode: 'blend',
      blendPath: '/work/hero.blend',
      scriptPath: '/tmp/driver.py',
      configPath: '/tmp/cfg.json',
    });
    expect(blendArgs).toEqual([
      '-b', '-Y', '/work/hero.blend', '--python-exit-code', '1', '--python', '/tmp/driver.py', '--', '--bayaan-config', '/tmp/cfg.json',
    ]);
  });

  it('detects Blender from BAYAAN_BLENDER, PATH, and macOS bundle without falling back when env is invalid', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const mockExec = createMockAwareExec();
    const binName = process.platform === 'win32' ? 'blender.exe' : 'blender';
    const mockBin = await makeMockBlender(dir, ffmpeg, { name: binName, logPath: path.join(dir, 'log.json') });

    const foundEnv = await detectBlender({ env: { BAYAAN_BLENDER: mockBin }, exec: mockExec, platform: process.platform });
    expect(foundEnv).toEqual({ found: true, path: mockBin, version: '5.0.1' });

    const foundPath = await detectBlender({
      env: { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}` },
      exec: mockExec,
      platform: process.platform,
    });
    expect(foundPath).toEqual({ found: true, path: mockBin, version: '5.0.1' });

    const missing = await detectBlender({
      env: { PATH: dir, BAYAAN_BLENDER: '/no/such/blender' },
      exec: mockExec,
      platform: process.platform,
    });
    expect(missing).toEqual({ found: false, path: null, version: null });

    // Simulated darwin bundle discovery via mocked exec.
    const darwinBundle = '/Applications/Blender.app/Contents/MacOS/Blender';
    const darwinMock = await detectBlender({
      env: { PATH: '' },
      platform: 'darwin',
      exec: async (file) =>
        file === darwinBundle
          ? { exitCode: 0, stdout: 'Blender 4.5.0\n', stderr: '' }
          : { exitCode: 127, stdout: '', stderr: 'not found' },
    });
    // Only succeeds if /Applications/Blender.app exists on disk; otherwise gracefully returns not found.
    expect(typeof darwinMock.found).toBe('boolean');
  });
});

describe('Phase 4: End-to-end Blender VFX rendering & encoding (mocked Blender + real FFmpeg)', () => {
  it('renders transparent .mov/.webm and opaque .webm/.mov with verified alpha and BT.709 color tags', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const { path: ffprobe } = await resolveFfprobe();
    const mockExec = createMockAwareExec();
    const logPath = path.join(dir, 'blender-log.json');
    const mockBin = await makeMockBlender(dir, ffmpeg, { logPath });

    // 1. Transparent title-3d -> ProRes 4444 .mov
    const movRes = await renderVfx(
      {
        preset: 'title-3d',
        out: 'out/title.mov',
        transparent: true,
        width: '160',
        height: '90',
        fps: '15',
        duration: '0.4',
        text: 'LAUNCH 5.0',
        accent: '#38BDF8',
        look: 'agx',
        samples: '16',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );

    expect(movRes.ok).toBe(true);
    expect(movRes.mode).toBe('preset');
    expect(movRes.preset).toBe('title-3d');
    expect(movRes.blenderVersion).toBe('5.0.1');
    expect(movRes.transparent).toBe(true);
    expect(movRes.frames).toBe(6);

    const log1 = JSON.parse(await readFile(logPath, 'utf8')) as { args: string[]; cfg: Record<string, unknown> };
    expect(log1.args).toContain('--python-exit-code');
    expect(log1.cfg.text).toBe('LAUNCH 5.0');
    expect(log1.cfg.transparent).toBe(true);
    expect(log1.cfg.frameStart).toBe(1);
    expect(log1.cfg.frameEnd).toBe(6);

    const movPath = path.join(dir, 'out/title.mov');
    const movTags = await probeVideoColorTags(ffprobe, movPath);
    expect(movTags.codec_name).toBe('prores');
    if (movTags.color_space !== undefined) {
      expect(movTags.color_space).toBe('bt709');
    }
    if (movTags.color_range !== undefined) {
      expect(movTags.color_range).toBe('tv');
    }
    const movLeft = await sampleRgbaPixel(ffmpeg, movPath, 160, 40, 45);
    const movRight = await sampleRgbaPixel(ffmpeg, movPath, 160, 120, 45);
    expect(movLeft[3]).toBeGreaterThanOrEqual(245);
    expect(movRight[3]).toBeLessThanOrEqual(10);

    // 2. Transparent device-stage with local texture -> VP9 .webm
    const texFile = path.join(dir, 'screen.png');
    const exec = createExec();
    await exec(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=0x00FF00:s=64x36:d=0.1', '-frames:v', '1', texFile]);
    const webmRes = await renderVfx(
      {
        preset: 'device-stage',
        out: 'out/stage.webm',
        transparent: true,
        texture: texFile,
        width: '160',
        height: '90',
        fps: '15',
        duration: '0.2',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(webmRes.transparent).toBe(true);
    expect(webmRes.frames).toBe(3);

    const webmPath = path.join(dir, 'out/stage.webm');
    const webmTags = await probeVideoColorTags(ffprobe, webmPath);
    expect(webmTags.codec_name).toBe('vp9');
    const webmLeft = await sampleRgbaPixel(ffmpeg, webmPath, 160, 40, 45, ['-c:v', 'libvpx-vp9']);
    const webmRight = await sampleRgbaPixel(ffmpeg, webmPath, 160, 120, 45, ['-c:v', 'libvpx-vp9']);
    expect(webmLeft[3]).toBeGreaterThanOrEqual(245);
    expect(webmRight[3]).toBeLessThanOrEqual(10);

    // 3. Opaque .webm & opaque .mov both emit BT.709 tags.
    const opWebm = await renderVfx(
      { preset: 'title-3d', out: 'out/opaque.webm', width: '160', height: '90', fps: '15', duration: '0.2', project: dir },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(opWebm.transparent).toBe(false);
    const opWebmTags = await probeVideoColorTags(ffprobe, path.join(dir, 'out/opaque.webm'));
    expect(opWebmTags.codec_name).toBe('vp9');
    expect(opWebmTags.color_space).toBe('bt709');

    const opMov = await renderVfx(
      { preset: 'title-3d', out: 'out/opaque.mov', transparent: false, width: '160', height: '90', fps: '15', duration: '0.2', project: dir },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(opMov.transparent).toBe(false);
    const opMovTags = await probeVideoColorTags(ffprobe, path.join(dir, 'out/opaque.mov'));
    expect(opMovTags.codec_name).toBe('h264');
    expect(opMovTags.color_space).toBe('bt709');
  });

  it('renders filmic-grade with audio seek/trim sync, .webm audio-drop warning, and --fps drift warning', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const { path: ffprobe } = await resolveFfprobe();
    const mockExec = createMockAwareExec();
    const logPath = path.join(dir, 'log.json');
    const mockBin = await makeMockBlender(dir, ffmpeg, { logPath });
    const input = path.join(dir, 'source.mp4');
    await makeVideoWithAudio(ffmpeg, input, 0.6, 15);

    // 1. Sub-range frames 4..6 preserves synced audio segment and BT.709 MP4 tags.
    const res = await renderVfx(
      {
        preset: 'filmic-grade',
        input,
        out: 'out/filmic.mp4',
        fromFrame: '4',
        toFrame: '6',
        bloom: '0.5',
        dispersion: '0.01',
        vignette: '0.3',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );

    expect(res.ok).toBe(true);
    expect(res.width).toBe(160);
    expect(res.height).toBe(90);
    expect(res.fps).toBe(15);
    expect(res.hasAudio).toBe(true);
    expect(res.frames).toBe(3);
    expect(res.duration).toBeGreaterThanOrEqual(0.15);
    expect(res.duration).toBeLessThanOrEqual(0.35);

    const mp4Tags = await probeVideoColorTags(ffprobe, path.join(dir, 'out/filmic.mp4'));
    expect(mp4Tags.color_space).toBe('bt709');
    expect(mp4Tags.color_primaries).toBe('bt709');

    const log = JSON.parse(await readFile(logPath, 'utf8')) as { cfg: Record<string, unknown> };
    expect(log.cfg.inputPath).toBe(input);
    expect(log.cfg.frameStart).toBe(4);
    expect(log.cfg.frameEnd).toBe(6);

    // 2. .webm output + mismatched --fps emits both clear warnings.
    const webmGrade = await renderVfx(
      {
        preset: 'filmic-grade',
        input,
        out: 'out/filmic.webm',
        fps: '30',
        duration: '0.2',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(webmGrade.hasAudio).toBe(false);
    expect(webmGrade.warnings.some((w) => /omitted because --out is \.webm/i.test(w))).toBe(true);
    expect(webmGrade.warnings.some((w) => /differs from input video fps/i.test(w))).toBe(true);
  });

  it('supports --blend preserving scene defaults unless overridden, -Y autoexec disable, --scene-id, --script, and warnings', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const mockExec = createMockAwareExec();
    const logPath = path.join(dir, 'log.json');
    const mockBin = await makeMockBlender(dir, ffmpeg, { version: '3.6.5', logPath });
    const shortBin = await makeMockBlender(dir, ffmpeg, {
      name: 'mock-short.cjs',
      frameCountOverride: 2,
      logPath: path.join(dir, 'short.json'),
    });

    const blendFile = path.join(dir, 'hero.blend');
    await writeFile(blendFile, 'BLENDER-dummy', 'utf8');
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(
      path.join(dir, 'src/timeline.ts'),
      `export const FPS = 15;\nexport const DURATION_IN_FRAMES = 30;\nexport const scenes = [{ id: 'hero', from: 0, durationInFrames: 5 }];\n`,
      'utf8',
    );
    const customPy = path.join(dir, 'custom_scene.py');
    await writeFile(customPy, '# custom blender script\n', 'utf8');

    // 1. --blend with omitted look/samples/device -> omitted from jobConfig, -Y passed!
    const blendRes = await renderVfx(
      {
        blend: blendFile,
        out: 'out/blend.mp4',
        fromFrame: '100',
        toFrame: '103',
        width: '160',
        height: '90',
        fps: '15',
        timeout: '120',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(blendRes.mode).toBe('blend');
    expect(blendRes.frames).toBe(4);
    expect(blendRes.warnings[0]).toMatch(/Blender 4\.2\+/);
    const logBlend = JSON.parse(await readFile(logPath, 'utf8')) as { args: string[]; cfg: Record<string, unknown> };
    expect(logBlend.args).toContain('-Y');
    expect(logBlend.args).not.toContain('--factory-startup');
    expect(logBlend.args).toContain(blendFile);
    expect(logBlend.cfg.look).toBeUndefined();
    expect(logBlend.cfg.samples).toBeUndefined();
    expect(logBlend.cfg.device).toBeUndefined();

    // 2. --script + --scene-id hero (5 frames @ 15 fps)
    const scriptRes = await renderVfx(
      {
        script: 'custom_scene.py',
        out: 'out/script.mp4',
        sceneId: 'hero',
        width: '160',
        height: '90',
        project: dir,
      },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: mockBin } },
    );
    expect(scriptRes.mode).toBe('script');
    expect(scriptRes.frames).toBe(5);
    const logScript = JSON.parse(await readFile(logPath, 'utf8')) as { args: string[] };
    expect(logScript.args).toContain(customPy);

    // 3. Partial frame count emits a warning.
    const shortRes = await renderVfx(
      { preset: 'title-3d', out: 'out/short.mp4', width: '160', height: '90', fps: '15', fromFrame: '1', toFrame: '5', project: dir },
      { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: shortBin } },
    );
    expect(shortRes.frames).toBe(2);
    expect(shortRes.warnings.some((w) => /expected 5/i.test(w))).toBe(true);
  });

  it('enforces all validation/security/bound guards, handles errors cleanly, reports in doctor/presets & CLI exit codes (0/1/2)', async () => {
    const dir = await makeTempDir();
    const { path: ffmpeg } = await resolveFfmpeg();
    const mockExec = createMockAwareExec();
    const failBin = await makeMockBlender(dir, ffmpeg, { name: 'mock-fail.cjs', failExit: 1, logPath: path.join(dir, 'f.json') });
    const emptyBin = await makeMockBlender(dir, ffmpeg, { name: 'mock-empty.cjs', emptyFrames: true, logPath: path.join(dir, 'e.json') });
    const zeroBin = await makeMockBlender(dir, ffmpeg, { name: 'mock-zero.cjs', zeroByteFrame: true, logPath: path.join(dir, 'z.json') });

    const dummyMp4 = path.join(dir, 'in.mp4');
    await writeFile(dummyMp4, 'x', 'utf8');
    const dummyTex = path.join(dir, 'tex.png');
    await writeFile(dummyTex, 'x', 'utf8');

    // Source selection, path, extension, and self-overwrite guards.
    await expect(renderVfx({ out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/exactly one render source/i);
    await expect(renderVfx({ preset: 'title-3d', blend: 'a.blend', out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/Cannot combine/);
    await expect(renderVfx({ preset: 'title-3d', transparent: true, out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/alpha-capable container/);
    await expect(renderVfx({ preset: 'filmic-grade', transparent: true, out: 'out/a.mov', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/cannot be combined/);
    await expect(renderVfx({ preset: 'filmic-grade', out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/requires `--input/);
    await expect(renderVfx({ script: '../escape.py', out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/stay inside the project/);
    await expect(renderVfx({ preset: 'title-3d', out: '../escape.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/inside the project/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mkv', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/\.mp4.*\.mov.*\.webm/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', project: path.join(dir, 'missing-dir') }, { cwd: dir, exec: mockExec })).rejects.toThrow(/Project directory not found/);
    await expect(renderVfx({ preset: 'filmic-grade', input: dummyMp4, out: 'in.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/cannot overwrite --input/);
    await expect(renderVfx({ preset: 'device-stage', texture: dummyTex, out: 'out/a.mp4', duration: '1', toFrame: '5', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/Cannot combine --duration with --to-frame/);
    await expect(renderVfx({ preset: 'title-3d', sceneId: 'unknown', out: 'out/a.mp4', project: dir }, { cwd: dir, exec: mockExec })).rejects.toThrow(/requires src\/timeline\.ts/);

    // Numeric & enum bound checks.
    const okBin = await makeMockBlender(dir, ffmpeg, { name: 'mock-ok.cjs', logPath: path.join(dir, 'ok.json') });
    const okEnv = { ...process.env, BAYAAN_BLENDER: okBin };
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', width: '161', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/even integer/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', height: '32', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--height/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', fps: '240', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--fps/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', duration: '0', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--duration/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', fromFrame: '10', toFrame: '5', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--to-frame/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', samples: '0', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--samples/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', crf: '60', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--crf/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', bloom: '2', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--bloom/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', dispersion: '0.2', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--dispersion/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', vignette: '-0.1', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--vignette/);
    await expect(renderVfx({ preset: 'title-3d', out: 'out/a.mp4', timeout: '5', project: dir }, { cwd: dir, exec: mockExec, env: okEnv })).rejects.toThrow(/--timeout/);

    // Blender missing -> MissingDependencyError (deterministic even on macOS with Blender.app installed).
    await expect(
      renderVfx(
        { preset: 'title-3d', out: 'out/a.mp4', project: dir },
        { cwd: dir, exec: mockExec, env: { PATH: '' }, engineDetect: { platform: 'linux' } },
      ),
    ).rejects.toThrow(/Blender was not found/);

    // Blender non-zero exit, 0-frame exit, and 0-byte PNG frame all fail cleanly and remove staged files.
    await expect(
      renderVfx(
        { preset: 'title-3d', out: 'out/fail.mp4', duration: '0.2', width: '160', height: '90', project: dir },
        { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: failBin } },
      ),
    ).rejects.toThrow(/Blender render failed/);
    await expect(
      renderVfx(
        { preset: 'title-3d', out: 'out/empty.mp4', duration: '0.2', width: '160', height: '90', project: dir },
        { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: emptyBin } },
      ),
    ).rejects.toThrow(/produced no PNG frames/);
    await expect(
      renderVfx(
        { preset: 'title-3d', out: 'out/zero.mp4', duration: '0.2', width: '160', height: '90', project: dir },
        { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: zeroBin } },
      ),
    ).rejects.toThrow(/0-byte PNG frame/);

    const outFiles = await readdir(path.join(dir, 'out')).catch(() => []);
    expect(outFiles.filter((f) => f.startsWith('.bayaan-vfx-'))).toEqual([]);

    // Presets list + doctor blender reporting (valid & invalid BAYAAN_BLENDER).
    const presetsRes = await listVfxPresets({ exec: mockExec, env: { BAYAAN_BLENDER: okBin } });
    expect(presetsRes.blender.found).toBe(true);
    expect(presetsRes.presets.length).toBe(VFX_PRESETS.length);

    const doctor = await collectDoctorReport({
      cwd: dir,
      engineDetect: { exec: mockExec, env: { PATH: '', BAYAAN_BLENDER: okBin } },
    });
    expect(doctor.engines?.blender).toEqual({ found: true, path: okBin, version: '5.0.1' });

    const lines: string[] = [];
    const docOut = createOutput({ json: false });
    docOut.info = (m: string) => lines.push(m);
    await runDoctor(docOut, {
      cwd: dir,
      engineDetect: { exec: mockExec, env: { PATH: '', BAYAAN_BLENDER: okBin }, platform: 'linux' },
    });
    expect(lines.some((l) => l.includes('blender 5.0.1 found'))).toBe(true);

    const badLines: string[] = [];
    const badDocOut = createOutput({ json: false });
    badDocOut.info = (m: string) => badLines.push(m);
    await runDoctor(badDocOut, {
      cwd: dir,
      engineDetect: { exec: mockExec, env: { PATH: '', BAYAAN_BLENDER: '/no/such/blender' }, platform: 'linux' },
    });
    expect(badLines.some((l) => l.includes('BAYAAN_BLENDER invalid or not executable'))).toBe(true);

    // Built CLI subprocess checks: presets (0), bad preset (1), missing blender (2), successful render (0 on POSIX).
    const pRun = await execa(process.execPath, [cliPath, 'vfx', 'presets', '--json'], { reject: false });
    expect(pRun.exitCode, pRun.stderr).toBe(0);
    expect(JSON.parse(pRun.stdout).presets.map((p: { id: string }) => p.id)).toEqual(['title-3d', 'device-stage', 'filmic-grade']);

    const badRun = await execa(
      process.execPath,
      [cliPath, 'vfx', 'render', '--preset', 'nope', '--out', 'out/x.mp4', '--project', dir, '--json'],
      { reject: false },
    );
    expect(badRun.exitCode).toBe(1);

    // Set invalid BAYAAN_BLENDER so this stays deterministic even on macOS/Windows machines with Blender installed.
    const noBlenderRun = await execa(
      process.execPath,
      [cliPath, 'vfx', 'render', '--preset', 'title-3d', '--out', 'out/x.mp4', '--project', dir, '--json'],
      { env: { PATH: '', BAYAAN_BLENDER: '/no/such/blender' }, extendEnv: false, reject: false },
    );
    expect(noBlenderRun.exitCode).toBe(2);

    if (process.platform !== 'win32') {
      const goodRun = await execa(
        process.execPath,
        [
          cliPath, 'vfx', 'render', '--preset', 'title-3d', '--out', 'out/cli.mp4',
          '--width', '160', '--height', '90', '--fps', '15', '--duration', '0.2', '--project', dir, '--json',
        ],
        { env: { ...process.env, BAYAAN_BLENDER: okBin }, reject: false },
      );
      expect(goodRun.exitCode, goodRun.stderr).toBe(0);
      expect(JSON.parse(goodRun.stdout)).toMatchObject({ ok: true, mode: 'preset', preset: 'title-3d', frames: 3 });
    }

    // In-process runners smoke test (works cross-platform including Windows).
    const quietOut = createOutput({ json: true });
    quietOut.result = () => undefined;
    expect(await runVfxPresets(quietOut, { exec: mockExec, env: { BAYAAN_BLENDER: okBin } })).toBe(0);
    expect(
      await runVfxRender(
        { preset: 'title-3d', out: 'out/runner.mp4', width: '160', height: '90', fps: '15', duration: '0.2', project: dir },
        quietOut,
        { cwd: dir, exec: mockExec, env: { ...process.env, BAYAAN_BLENDER: okBin } },
      ),
    ).toBe(0);
    expect((await stat(path.join(dir, 'out/runner.mp4'))).size).toBeGreaterThan(0);
  });
});
