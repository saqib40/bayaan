import { z } from 'zod';
import { BayaanError } from '../errors.js';

export const VFX_PRESET_IDS = ['title-3d', 'device-stage', 'filmic-grade'] as const;
export type VfxPresetId = (typeof VFX_PRESET_IDS)[number];

export const vfxPresetInfoSchema = z.object({
  id: z.enum(VFX_PRESET_IDS),
  title: z.string(),
  description: z.string(),
  supportsTransparent: z.boolean(),
  requiresInput: z.boolean(),
  parameters: z.array(z.string()),
});

export type VfxPresetInfo = z.infer<typeof vfxPresetInfoSchema>;

export const VFX_TITLE_MATERIALS = ['metallic', 'matte', 'emissive', 'light'] as const;
export type VfxTitleMaterial = (typeof VFX_TITLE_MATERIALS)[number];

export const VFX_DEVICE_FRAMINGS = ['hero', 'macro', 'wide'] as const;
export type VfxDeviceFraming = (typeof VFX_DEVICE_FRAMINGS)[number];

export const VFX_DEVICE_LIGHTINGS = ['dark', 'studio', 'bright'] as const;
export type VfxDeviceLighting = (typeof VFX_DEVICE_LIGHTINGS)[number];

export const VFX_RENDER_ENGINES = ['cycles', 'eevee'] as const;
export type VfxRenderEngine = (typeof VFX_RENDER_ENGINES)[number];

export const VFX_PRESETS: readonly VfxPresetInfo[] = [
  {
    id: 'title-3d',
    title: '3D Extruded Hero Title',
    description: 'Beveled 3D typography with custom font/material presets, optical Fog Glow bloom, studio reflection cards, tracking control, auto-fit framing, and AgX filmic tone mapping.',
    supportsTransparent: true,
    requiresInput: false,
    parameters: ['--text', '--font', '--material', '--tracking', '--scale', '--y-offset', '--accent', '--bg', '--transparent', '--look', '--engine', '--render-engine', '--samples', '--draft', '--cache'],
  },
  {
    id: 'device-stage',
    title: '3D Studio Device Stage',
    description: 'Studio 3D display slab with studio rim softboxes, brushed reflective floor, configurable framing/lighting, eased dolly, and optional local image/video screen texture.',
    supportsTransparent: true,
    requiresInput: false,
    parameters: ['--texture', '--framing', '--lighting', '--accent', '--bg', '--transparent', '--look', '--engine', '--render-engine', '--samples', '--draft', '--cache'],
  },
  {
    id: 'filmic-grade',
    title: '32-Bit Linear Filmic Compositor',
    description: 'Blender 4.x/5.x Compositor pass on an existing video: AgX/Filmic view transform, exposure control, optical Fog Glow bloom, lens dispersion, and optical vignette.',
    supportsTransparent: false,
    requiresInput: true,
    parameters: ['--input', '--exposure', '--bloom', '--dispersion', '--vignette', '--look', '--cache'],
  },
] as const;

export const vfxJobConfigSchema = z.object({
  mode: z.enum(['preset', 'blend', 'script']),
  preset: z.enum(VFX_PRESET_IDS).optional(),
  framesDir: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  fpsRational: z.string().optional(),
  frameStart: z.number().int().min(1),
  frameEnd: z.number().int().min(1),
  transparent: z.boolean(),
  engine: z.enum(['auto', 'eevee', 'cycles']),
  renderEngine: z.enum(VFX_RENDER_ENGINES).optional(),
  samples: z.number().int().min(1).max(4096).optional(),
  device: z.enum(['auto', 'cpu', 'gpu']).optional(),
  look: z.enum(['agx', 'filmic', 'standard']).optional(),
  draft: z.boolean().optional(),
  text: z.string().optional(),
  fontPath: z.string().optional(),
  material: z.enum(VFX_TITLE_MATERIALS).optional(),
  tracking: z.number().min(0.5).max(3).optional(),
  textScale: z.number().min(0.2).max(3).optional(),
  yOffset: z.number().min(-2).max(2).optional(),
  framing: z.enum(VFX_DEVICE_FRAMINGS).optional(),
  lighting: z.enum(VFX_DEVICE_LIGHTINGS).optional(),
  accentRgb: z.tuple([z.number(), z.number(), z.number()]).optional(),
  bgRgb: z.tuple([z.number(), z.number(), z.number()]).optional(),
  texturePath: z.string().optional(),
  inputPath: z.string().optional(),
  exposure: z.number().min(-3).max(3).optional(),
  bloom: z.number().min(0).max(1).optional(),
  dispersion: z.number().min(0).max(0.05).optional(),
  vignette: z.number().min(0).max(1).optional(),
});

export type VfxJobConfig = z.infer<typeof vfxJobConfigSchema>;

/** Parses `#RRGGBB` / `0xRRGGBB` / `RRGGBB` into linear sRGB-normalized `[r, g, b]` in `0..1` for Blender shaders. */
export function parseHexToLinearRgb(raw: string, flag: string): [number, number, number] {
  const match = /^(?:#|0x)?([0-9a-fA-F]{6})$/.exec(raw.trim());
  if (!match?.[1]) {
    throw new BayaanError(`${flag} must be a 6-digit hex color (e.g. #38BDF8 or 0x38BDF8); got "${raw}".`);
  }
  const hex = match[1];
  const toLinear = (byte: number) => {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const r = toLinear(parseInt(hex.slice(0, 2), 16));
  const g = toLinear(parseInt(hex.slice(2, 4), 16));
  const b = toLinear(parseInt(hex.slice(4, 6), 16));
  return [Math.round(r * 1e5) / 1e5, Math.round(g * 1e5) / 1e5, Math.round(b * 1e5) / 1e5];
}

/** Parses major version number from a Blender version string such as `"5.0.1"` or `"4.3.2"`. */
export function parseBlenderMajorVersion(version: string | null | undefined): number | null {
  if (!version) return null;
  const match = /^(\d+)\./.exec(version.trim());
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

/**
 * Builds deterministic headless Blender CLI argv:
 * - Passes `-Y` (`--disable-autoexec`) in `--blend` mode to prevent untrusted `.blend` files from auto-running embedded Python.
 * - Always passes `--python-exit-code 1` so Python exceptions inside Blender fail non-zero.
 */
export function buildBlenderArgs(options: {
  mode: 'preset' | 'blend' | 'script';
  blendPath?: string;
  scriptPath: string;
  configPath: string;
}): string[] {
  const args: string[] = ['-b'];
  if (options.mode === 'blend' && options.blendPath) {
    args.push('-Y', options.blendPath);
  } else {
    args.push('--factory-startup');
  }
  args.push(
    '--python-exit-code',
    '1',
    '--python',
    options.scriptPath,
    '--',
    '--bayaan-config',
    options.configPath,
  );
  return args;
}

/**
 * Self-contained Blender 4.x / 5.x headless Python driver.
 * All dynamic parameters arrive via `--bayaan-config <json>` (never interpolated into source)
 * and renders numbered PNG frames (`frame_000001.png`...) for Bayaan's deterministic FFmpeg encoder.
 */
export const BLENDER_VFX_DRIVER_SCRIPT = `import glob
import json
import math
import os
import sys
import bpy


def parse_config():
    argv = sys.argv
    if "--" not in argv:
        raise RuntimeError("Missing '--' separator for bayaan config arguments")
    extra = argv[argv.index("--") + 1:]
    if "--bayaan-config" not in extra:
        raise RuntimeError("Missing --bayaan-config <path>")
    cfg_path = extra[extra.index("--bayaan-config") + 1]
    with open(cfg_path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def has_linux_gpu_display():
    if not sys.platform.startswith("linux"):
        return True
    if os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"):
        return True
    return len(glob.glob("/dev/dri/renderD*")) > 0


def set_prop_or_socket(node, prop, socket_name, value):
    if socket_name and hasattr(node, "inputs") and socket_name in node.inputs:
        sock = node.inputs[socket_name]
        try:
            sock.default_value = value
            return True
        except TypeError:
            if isinstance(value, str):
                # Blender 5.0+ MENU sockets use Title Case identifiers (e.g. "Render Size", "Fog Glow", "High").
                sock.default_value = value.replace("_", " ").title()
                return True
            raise
    if prop and hasattr(node, prop):
        setattr(node, prop, value)
        return True
    return False


def enable_cycles_gpu(scene, require_gpu):
    addons = getattr(getattr(bpy.context, "preferences", None), "addons", None)
    cycles_addon = addons.get("cycles") if addons is not None and hasattr(addons, "get") else None
    prefs = getattr(cycles_addon, "preferences", None) if cycles_addon is not None else None
    if prefs is not None:
        for backend in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
            try:
                prefs.compute_device_type = backend
                prefs.get_devices()
            except (TypeError, RuntimeError, AttributeError):
                continue
            gpus = [d for d in getattr(prefs, "devices", []) if getattr(d, "type", "CPU") != "CPU"]
            if gpus:
                for d in prefs.devices:
                    d.use = getattr(d, "type", "CPU") != "CPU"
                scene.cycles.device = "GPU"
                return True
        try:
            prefs.compute_device_type = "NONE"
        except (TypeError, RuntimeError, AttributeError):
            pass
    if require_gpu:
        raise RuntimeError("--device gpu requested, but no supported Cycles GPU backend/device was found")
    scene.cycles.device = "CPU"
    return False


def get_available_render_engines(scene):
    available = {item.identifier for item in scene.render.bl_rna.properties["engine"].enum_items}
    render_engine_cls = getattr(getattr(bpy, "types", None), "RenderEngine", None)
    if render_engine_cls is not None and hasattr(render_engine_cls, "__subclasses__"):
        for sub in render_engine_cls.__subclasses__():
            bl_id = getattr(sub, "bl_idname", None)
            if bl_id:
                available.add(bl_id)
    return available


def apply_samples_and_device(scene, samples, device, draft=False):
    engine = scene.render.engine
    if engine == "CYCLES":
        if samples is not None:
            scene.cycles.samples = int(samples)
        if draft:
            if hasattr(scene.cycles, "use_adaptive_sampling"):
                scene.cycles.use_adaptive_sampling = True
            if hasattr(scene.cycles, "adaptive_threshold"):
                scene.cycles.adaptive_threshold = 0.08
            if hasattr(scene.cycles, "max_bounces"):
                scene.cycles.max_bounces = 4
            if hasattr(scene.cycles, "diffuse_bounces"):
                scene.cycles.diffuse_bounces = 2
            if hasattr(scene.cycles, "glossy_bounces"):
                scene.cycles.glossy_bounces = 2
        if device == "gpu":
            enable_cycles_gpu(scene, require_gpu=True)
        elif device == "auto":
            enable_cycles_gpu(scene, require_gpu=False)
        elif device == "cpu":
            scene.cycles.device = "CPU"
    else:
        if samples is not None and hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = int(samples)


def set_render_engine(scene, requested_engine, samples, device, force_cycles_cpu=False, draft=False):
    available = get_available_render_engines(scene)
    if force_cycles_cpu and "CYCLES" in available:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 1
        scene.cycles.use_denoising = False
        scene.cycles.device = "CPU"
        return

    if requested_engine == "cycles":
        engine = "CYCLES" if "CYCLES" in available else next(iter(available))
    elif requested_engine == "eevee":
        engine = None
        for cand in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"):
            if cand in available:
                engine = cand
                break
        if engine is None:
            engine = next(iter(available))
    elif requested_engine == "auto" and not has_linux_gpu_display() and "CYCLES" in available:
        # Avoid EEVEE EGL/display crashes on headless Linux CI/Docker/WSL environments.
        engine = "CYCLES"
    else:
        # Blender 5.0+ uses BLENDER_EEVEE; Blender 4.2-4.5 uses BLENDER_EEVEE_NEXT; fallback to CYCLES.
        engine = None
        for cand in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "CYCLES"):
            if cand in available:
                engine = cand
                break
        if engine is None:
            engine = next(iter(available))

    scene.render.engine = engine
    if engine == "CYCLES":
        scene.cycles.use_denoising = True
    apply_samples_and_device(scene, samples, device or "auto", draft=draft)


def set_color_management(scene, look):
    mapping = {
        "agx": ("AgX", "AgX - Punchy", "Filmic"),
        "filmic": ("Filmic", "Medium High Contrast", "Standard"),
        "standard": ("Standard", "None", "Standard"),
    }
    primary, look_name, fallback = mapping.get(look, ("AgX", "AgX - Punchy", "Filmic"))
    try:
        scene.view_settings.view_transform = primary
        try:
            scene.view_settings.look = look_name
        except TypeError:
            scene.view_settings.look = "None"
    except TypeError:
        try:
            scene.view_settings.view_transform = fallback
        except TypeError:
            scene.view_settings.view_transform = "Standard"
        try:
            scene.view_settings.look = "None"
        except TypeError:
            pass


def configure_output(scene, cfg):
    scene.render.resolution_x = int(cfg["width"])
    scene.render.resolution_y = int(cfg["height"])
    scene.render.resolution_percentage = 100

    fps_rat = cfg.get("fpsRational")
    if isinstance(fps_rat, str) and "/" in fps_rat:
        parts = fps_rat.split("/", 1)
        num = int(parts[0])
        den = int(parts[1])
        if num > 0 and den > 0:
            if den == 1:
                scene.render.fps = num
                scene.render.fps_base = 1.0
            else:
                scene.render.fps = int(math.ceil(num / den))
                scene.render.fps_base = (scene.render.fps * den) / float(num)
    else:
        fps = float(cfg["fps"])
        if abs(fps - round(fps)) < 1e-4:
            scene.render.fps = int(round(fps))
            scene.render.fps_base = 1.0
        else:
            scene.render.fps = int(math.ceil(fps))
            scene.render.fps_base = scene.render.fps / fps

    scene.frame_start = int(cfg["frameStart"])
    scene.frame_end = int(cfg["frameEnd"])
    scene.frame_step = 1
    scene.render.film_transparent = bool(cfg["transparent"])

    # Sanitize scene render flags so .blend files with stereo/border/video settings render clean PNG frames.
    if hasattr(scene.render, "use_multiview"):
        scene.render.use_multiview = False
    if hasattr(scene.render, "use_border"):
        scene.render.use_border = False
    if hasattr(scene.render, "use_crop_to_border"):
        scene.render.use_crop_to_border = False
    if hasattr(scene.render, "use_placeholder"):
        scene.render.use_placeholder = False
    if hasattr(scene.render, "use_overwrite"):
        scene.render.use_overwrite = True

    img_settings = scene.render.image_settings
    # Blender 5.0 requires media_type = "IMAGE" before switching file_format to "PNG" on video-saved .blend files.
    if hasattr(img_settings, "media_type"):
        img_settings.media_type = "IMAGE"
    if hasattr(img_settings, "color_management"):
        img_settings.color_management = "FOLLOW_SCENE"
    img_settings.file_format = "PNG"
    img_settings.color_mode = "RGBA" if cfg["transparent"] else "RGB"
    img_settings.color_depth = "8"
    scene.render.filepath = os.path.join(cfg["framesDir"], "frame_")
    scene.render.use_file_extension = True


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_world(scene, bg_rgb, transparent):
    world = bpy.data.worlds.new("BayaanWorld")
    scene.world = world
    if bpy.app.version < (5, 0, 0):
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (bg_rgb[0], bg_rgb[1], bg_rgb[2], 1.0)
    bg.inputs["Strength"].default_value = 0.0 if transparent else 1.0
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def add_area_light(scene, name, location, rotation_deg, energy, size, color=(1.0, 1.0, 1.0), size_y=None, visible_camera=None):
    light_data = bpy.data.lights.new(name=name, type="AREA")
    light_data.energy = energy
    light_data.size = size
    if size_y is not None and hasattr(light_data, "shape") and hasattr(light_data, "size_y"):
        light_data.shape = "RECTANGLE"
        light_data.size_y = size_y
    light_data.color = color
    light_obj = bpy.data.objects.new(name=name, object_data=light_data)
    scene.collection.objects.link(light_obj)
    light_obj.location = location
    light_obj.rotation_euler = tuple(math.radians(a) for a in rotation_deg)
    if visible_camera is not None and hasattr(light_obj, "visible_camera"):
        light_obj.visible_camera = bool(visible_camera)
    return light_obj


def add_emissive_fog_glow_compositor(scene, transparent):
    scene.render.use_compositing = True
    is_blender_5 = bpy.app.version >= (5, 0, 0)
    if is_blender_5:
        nt = bpy.data.node_groups.new("BayaanEmissiveGlowCompositor", "CompositorNodeTree")
        scene.compositing_node_group = nt
        nt.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        out_node = nt.nodes.new("NodeGroupOutput")
    else:
        scene.use_nodes = True
        nt = scene.node_tree
        nt.nodes.clear()
        out_node = nt.nodes.new("CompositorNodeComposite")

    rl = nt.nodes.new("CompositorNodeRLayers")
    glare = nt.nodes.new("CompositorNodeGlare")
    set_prop_or_socket(glare, "glare_type", "Type", "FOG_GLOW")
    set_prop_or_socket(glare, "quality", "Quality", "HIGH")
    if hasattr(glare, "inputs") and "Strength" in glare.inputs:
        glare.inputs["Strength"].default_value = 1.0
    else:
        set_prop_or_socket(glare, "mix", "Mix", 0.45)
    set_prop_or_socket(glare, "threshold", "Threshold", 0.20)
    if hasattr(glare, "inputs") and "Size" in glare.inputs:
        glare.inputs["Size"].default_value = 0.38
    elif hasattr(glare, "size"):
        glare.size = 7
    nt.links.new(rl.outputs["Image"], glare.inputs["Image"])

    final_socket = glare.outputs["Image"]
    if transparent and hasattr(glare, "outputs") and "Glare" in glare.outputs and "Alpha" in rl.outputs:
        try:
            # Preserve optical Fog Glow halo in straight-alpha PNG/ProRes 4444 by unioning alpha with max(R, G, B) of glare.
            sep = nt.nodes.new("CompositorNodeSeparateColor")
            nt.links.new(glare.outputs["Glare"], sep.inputs["Image"])

            math_id = "ShaderNodeMath" if is_blender_5 else "CompositorNodeMath"
            max_rg = nt.nodes.new(math_id)
            max_rg.operation = "MAXIMUM"
            nt.links.new(sep.outputs["Red"], max_rg.inputs[0])
            nt.links.new(sep.outputs["Green"], max_rg.inputs[1])

            max_rgb = nt.nodes.new(math_id)
            max_rgb.operation = "MAXIMUM"
            max_rgb.use_clamp = True
            nt.links.new(max_rg.outputs["Value"], max_rgb.inputs[0])
            nt.links.new(sep.outputs["Blue"], max_rgb.inputs[1])

            # Smooth alpha floor clamp on linear glare tail: remap [0.05, 1.0] -> [0.0, 1.0]
            # so faint wide-kernel Fog Glow scatter stays exact A=0 in far background and corners.
            glow_floor = nt.nodes.new(math_id)
            glow_floor.operation = "SUBTRACT"
            glow_floor.use_clamp = True
            nt.links.new(max_rgb.outputs["Value"], glow_floor.inputs[0])
            glow_floor.inputs[1].default_value = 0.05

            glow_norm = nt.nodes.new(math_id)
            glow_norm.operation = "DIVIDE"
            glow_norm.use_clamp = True
            nt.links.new(glow_floor.outputs["Value"], glow_norm.inputs[0])
            glow_norm.inputs[1].default_value = 0.95

            # Perceptual gamma lift on halo alpha (0 -> 0, 1 -> 1) so sRGB straight-alpha compositing matches opaque AgX Fog Glow radiance.
            glow_alpha = nt.nodes.new(math_id)
            glow_alpha.operation = "POWER"
            glow_alpha.use_clamp = True
            nt.links.new(glow_norm.outputs["Value"], glow_alpha.inputs[0])
            glow_alpha.inputs[1].default_value = 0.5

            alpha_union = nt.nodes.new(math_id)
            alpha_union.operation = "MAXIMUM"
            alpha_union.use_clamp = True
            nt.links.new(rl.outputs["Alpha"], alpha_union.inputs[0])
            nt.links.new(glow_alpha.outputs["Value"], alpha_union.inputs[1])

            # Boost premultiplied glow RGB before straight-alpha unpremultiplication so AgX keeps vivid halo saturation.
            glow_rgb_socket = glare.outputs["Image"]
            if is_blender_5:
                boost = nt.nodes.new("ShaderNodeMix")
                boost.data_type = "RGBA"
                boost.blend_type = "ADD"
                boost.inputs["Factor"].default_value = 1.0
                rgba_a = next(s for s in boost.inputs if s.name == "A" and getattr(s, "type", "") == "RGBA")
                rgba_b = next(s for s in boost.inputs if s.name == "B" and getattr(s, "type", "") == "RGBA")
                rgba_out = next(s for s in boost.outputs if s.name == "Result" and getattr(s, "type", "") == "RGBA")
                nt.links.new(glare.outputs["Image"], rgba_a)
                nt.links.new(glare.outputs["Glare"], rgba_b)
                glow_rgb_socket = rgba_out
            else:
                boost = nt.nodes.new("CompositorNodeMixRGB")
                boost.blend_type = "ADD"
                boost.inputs["Fac"].default_value = 1.0
                nt.links.new(glare.outputs["Image"], boost.inputs[1])
                nt.links.new(glare.outputs["Glare"], boost.inputs[2])
                glow_rgb_socket = boost.outputs["Image"]

            set_alpha = nt.nodes.new("CompositorNodeSetAlpha")
            set_prop_or_socket(set_alpha, "mode", "Type", "REPLACE_ALPHA")
            nt.links.new(glow_rgb_socket, set_alpha.inputs["Image"])
            nt.links.new(alpha_union.outputs["Value"], set_alpha.inputs["Alpha"])
            final_socket = set_alpha.outputs["Image"]
        except (KeyError, RuntimeError, AttributeError, StopIteration, TypeError):
            final_socket = glare.outputs["Image"]

    nt.links.new(final_socket, out_node.inputs[0])


def add_animated_camera(scene, start_loc, end_loc, frame_start, frame_end, target_loc=(0.0, 0.0, 0.0), lens=50.0):
    cam_data = bpy.data.cameras.new("BayaanCamera")
    cam_data.lens = lens
    cam_obj = bpy.data.objects.new("BayaanCamera", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    target = bpy.data.objects.new("BayaanCameraTarget", None)
    target.location = target_loc
    scene.collection.objects.link(target)

    constraint = cam_obj.constraints.new(type="TRACK_TO")
    constraint.target = target
    constraint.track_axis = "TRACK_NEGATIVE_Z"
    constraint.up_axis = "UP_Y"

    cam_obj.location = start_loc
    cam_obj.keyframe_insert(data_path="location", frame=int(frame_start))
    cam_obj.location = end_loc
    cam_obj.keyframe_insert(data_path="location", frame=int(frame_end))
    return cam_obj


def fit_object_to_camera_frustum(obj, width, height, cam_distance, lens=50.0, sensor_width=36.0):
    view_layer = getattr(bpy.context, "view_layer", None)
    if view_layer is not None and hasattr(view_layer, "update"):
        view_layer.update()
    dims = getattr(obj, "dimensions", None)
    if not dims:
        return
    # Blender Object.dimensions is in local object space: FONT curves lie in local XY (Z is extrude thickness).
    obj_w = float(dims[0])
    obj_h = float(dims[1]) if len(dims) > 1 else 0.0
    if obj_w <= 0.0 or obj_h <= 0.0:
        return
    aspect = float(width) / max(1.0, float(height))
    if aspect >= 1.0:
        vis_w = cam_distance * (sensor_width / lens)
        vis_h = vis_w / aspect
    else:
        vis_h = cam_distance * (sensor_width / lens)
        vis_w = vis_h * aspect
    scale = min(1.0, (vis_w * 0.78) / obj_w, (vis_h * 0.72) / obj_h)
    if scale < 1.0:
        obj.scale = (scale, scale, scale)


def build_title_3d(scene, cfg):
    clear_scene()
    scene = bpy.context.scene
    accent = cfg.get("accentRgb") or [0.04, 0.50, 0.94]
    bg_rgb = cfg.get("bgRgb") or [0.004, 0.006, 0.012]
    material_preset = cfg.get("material") or "metallic"
    tracking = float(cfg["tracking"]) if cfg.get("tracking") is not None else 1.05
    text_scale = float(cfg.get("textScale") or 1.0)
    y_offset = float(cfg.get("yOffset") or 0.0)
    is_transparent = bool(cfg["transparent"])
    setup_world(scene, bg_rgb, is_transparent)

    font_curve = bpy.data.curves.new(type="FONT", name="BayaanHeroTitle")
    font_curve.body = cfg.get("text") or "BAYAAN"
    font_path = cfg.get("fontPath")
    if font_path and os.path.isfile(font_path) and hasattr(bpy.data, "fonts"):
        font_curve.font = bpy.data.fonts.load(font_path, check_existing=True)
    font_curve.align_x = "CENTER"
    font_curve.align_y = "CENTER"
    if hasattr(font_curve, "space_character"):
        font_curve.space_character = tracking
    font_curve.extrude = 0.14
    font_curve.bevel_depth = 0.025
    font_curve.bevel_resolution = 4
    font_obj = bpy.data.objects.new(name="BayaanHeroTitle", object_data=font_curve)
    scene.collection.objects.link(font_obj)
    font_obj.rotation_euler = (math.radians(90), 0.0, 0.0)
    fit_object_to_camera_frustum(font_obj, cfg["width"], cfg["height"], cam_distance=4.6, lens=50.0)
    if abs(text_scale - 1.0) > 1e-4:
        cur = getattr(font_obj, "scale", (1.0, 1.0, 1.0))
        font_obj.scale = (cur[0] * text_scale, cur[1] * text_scale, cur[2] * text_scale)
    if abs(y_offset) > 1e-4:
        font_obj.location = (0.0, 0.0, y_offset)

    mat = bpy.data.materials.new(name="TitleSurface")
    if bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        if material_preset == "matte":
            bsdf.inputs["Base Color"].default_value = (accent[0], accent[1], accent[2], 1.0)
            bsdf.inputs["Metallic"].default_value = 0.05
            bsdf.inputs["Roughness"].default_value = 0.55
        elif material_preset == "emissive":
            bsdf.inputs["Base Color"].default_value = (accent[0], accent[1], accent[2], 1.0)
            bsdf.inputs["Metallic"].default_value = 0.12
            bsdf.inputs["Roughness"].default_value = 0.25
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (accent[0], accent[1], accent[2], 1.0)
            if "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = 8.0
        elif material_preset == "light":
            lifted = (
                min(1.0, accent[0] * 0.45 + 0.55),
                min(1.0, accent[1] * 0.45 + 0.55),
                min(1.0, accent[2] * 0.45 + 0.55),
                1.0,
            )
            bsdf.inputs["Base Color"].default_value = lifted
            bsdf.inputs["Metallic"].default_value = 0.35
            bsdf.inputs["Roughness"].default_value = 0.24
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = lifted
            if "Emission Strength" in bsdf.inputs:
                bsdf.inputs["Emission Strength"].default_value = 0.30
        else:
            bsdf.inputs["Base Color"].default_value = (accent[0], accent[1], accent[2], 1.0)
            bsdf.inputs["Metallic"].default_value = 0.88
            bsdf.inputs["Roughness"].default_value = 0.20
    font_obj.data.materials.append(mat)

    add_area_light(scene, "KeyLight", (-3.2, -3.5, 3.0), (52, 0, -40), 260.0, 3.5, (1.0, 0.98, 0.95), visible_camera=False)
    add_area_light(scene, "RimLight", (3.5, 2.5, 2.4), (65, 0, 130), 220.0, 2.5, tuple(accent), visible_camera=False)
    add_area_light(scene, "FillLight", (2.8, -4.0, -1.2), (105, 0, 32), 70.0, 4.0, (0.75, 0.85, 1.0), visible_camera=False)

    if material_preset == "metallic":
        # Studio reflection cards so metallic gold/chrome bevels gleam instead of reflecting pitch-black emptiness.
        add_area_light(
            scene,
            "MetallicCardTop",
            (0.0, -2.6, 3.4),
            (38, 0, 0),
            620.0,
            6.0,
            (1.0, 0.98, 0.94),
            size_y=2.6,
            visible_camera=False,
        )
        add_area_light(
            scene,
            "MetallicCardSide",
            (4.2, -2.8, 0.6),
            (80, 0, 56),
            440.0,
            2.4,
            (0.92, 0.96, 1.0),
            size_y=5.0,
            visible_camera=False,
        )
    elif material_preset == "emissive":
        add_emissive_fog_glow_compositor(scene, is_transparent)

    add_animated_camera(
        scene,
        (-0.45, -5.8, 0.25),
        (0.25, -4.6, 0.05),
        cfg["frameStart"],
        cfg["frameEnd"],
        (0.0, 0.0, 0.0),
        lens=50.0,
    )
    return scene


def build_device_stage(scene, cfg):
    clear_scene()
    scene = bpy.context.scene
    accent = cfg.get("accentRgb") or [0.04, 0.50, 0.94]
    bg_rgb = cfg.get("bgRgb") or [0.004, 0.006, 0.012]
    framing = cfg.get("framing") or "hero"
    lighting = cfg.get("lighting") or "dark"
    is_transparent = bool(cfg["transparent"])
    world_rgb = bg_rgb
    if lighting == "bright" and cfg.get("bgRgb") is None:
        world_rgb = [0.22, 0.24, 0.28]
    elif lighting == "studio" and cfg.get("bgRgb") is None:
        world_rgb = [0.025, 0.032, 0.048]
    setup_world(scene, world_rgb, is_transparent)

    # Subtle brushed dark studio floor plane for soft specular bounce reflection (omitted when transparent).
    if not is_transparent:
        bpy.ops.mesh.primitive_plane_add(size=24.0, location=(0.0, 0.0, -1.12))
        floor = bpy.context.active_object
        floor_mat = bpy.data.materials.new("StudioFloor")
        if bpy.app.version < (5, 0, 0):
            floor_mat.use_nodes = True
        bsdf = floor_mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            floor_mul = 1.9 if lighting == "bright" else (1.7 if lighting == "studio" else 1.5)
            floor_lift = 0.012 if lighting != "bright" else 0.02
            bsdf.inputs["Base Color"].default_value = (
                min(1.0, world_rgb[0] * floor_mul + floor_lift),
                min(1.0, world_rgb[1] * floor_mul + floor_lift),
                min(1.0, world_rgb[2] * floor_mul + floor_lift * 1.15),
                1.0,
            )
            bsdf.inputs["Roughness"].default_value = 0.22
            bsdf.inputs["Metallic"].default_value = 0.25
        floor.data.materials.append(floor_mat)

    # Outer beveled metallic hardware slab (16:9 ratio).
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, 0.0))
    bezel = bpy.context.active_object
    bezel.scale = (3.35, 0.16, 1.92)
    bpy.ops.object.transform_apply(scale=True)
    bev = bezel.modifiers.new(name="Bevel", type="BEVEL")
    bev.width = 0.042
    bev.segments = 5

    bezel_mat = bpy.data.materials.new("DeviceBezel")
    if bpy.app.version < (5, 0, 0):
        bezel_mat.use_nodes = True
    bsdf = bezel_mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bezel_color = (0.26, 0.28, 0.31, 1.0) if lighting == "bright" else (0.14, 0.155, 0.185, 1.0)
        bsdf.inputs["Base Color"].default_value = bezel_color
        bsdf.inputs["Metallic"].default_value = 0.86
        bsdf.inputs["Roughness"].default_value = 0.24
        if "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = 0.25
    bezel.data.materials.append(bezel_mat)

    # Emissive 16:9 display plane recessed cleanly on front of bezel.
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(0.0, -0.082, 0.0), rotation=(math.radians(90), 0.0, 0.0))
    screen = bpy.context.active_object
    screen.scale = (3.16, 1.78, 1.0)
    bpy.ops.object.transform_apply(scale=True)

    screen_mat = bpy.data.materials.new("DeviceScreen")
    if bpy.app.version < (5, 0, 0):
        screen_mat.use_nodes = True
    nt = screen_mat.node_tree
    nt.nodes.clear()
    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    emit.inputs["Strength"].default_value = 1.25
    nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

    texture_path = cfg.get("texturePath")
    if texture_path and os.path.isfile(texture_path):
        img = bpy.data.images.load(texture_path, check_existing=True)
        size = getattr(img, "size", None)
        if size is not None and len(size) >= 2 and size[0] == 0:
            raise RuntimeError(f"Blender could not decode --texture file: {texture_path}")
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        if getattr(img, "source", None) == "MOVIE":
            clip_frames = getattr(img, "frame_duration", 0) or 0
            tex.image_user.frame_duration = clip_frames if clip_frames > 0 else (int(cfg["frameEnd"]) - int(cfg["frameStart"]) + 1)
            tex.image_user.frame_start = int(cfg["frameStart"])
            tex.image_user.frame_offset = 0
            tex.image_user.use_cyclic = True
            tex.image_user.use_auto_refresh = True
        nt.links.new(tex.outputs["Color"], emit.inputs["Color"])
    else:
        emit.inputs["Color"].default_value = (accent[0], accent[1], accent[2], 1.0)
    screen.data.materials.append(screen_mat)

    # Studio rim softboxes (left & right vertical AREA kickers) + overhead key softbox + back floor bounce.
    rim_accent = (
        min(1.0, accent[0] * 0.65 + 0.35),
        min(1.0, accent[1] * 0.65 + 0.35),
        min(1.0, accent[2] * 0.65 + 0.35),
    )
    if lighting == "bright":
        top_e, left_e, right_e, fill_e, back_e = 620.0, 420.0, 420.0, 260.0, 320.0
    elif lighting == "studio":
        top_e, left_e, right_e, fill_e, back_e = 460.0, 380.0, 380.0, 160.0, 240.0
    else:
        top_e, left_e, right_e, fill_e, back_e = 360.0, 340.0, 340.0, 110.0, 190.0

    add_area_light(scene, "SoftboxTop", (0.0, -2.0, 3.8), (30, 0, 0), top_e, 5.5, (1.0, 0.99, 0.98), size_y=2.4, visible_camera=False)
    add_area_light(scene, "RimLeft", (-4.4, 0.95, 1.15), (76, 0, -108), left_e, 1.2, (0.90, 0.95, 1.0), size_y=2.2, visible_camera=False)
    add_area_light(scene, "RimRight", (4.4, 0.95, 1.15), (76, 0, 108), right_e, 1.2, rim_accent, size_y=2.2, visible_camera=False)
    add_area_light(scene, "FrontFill", (-2.6, -4.6, 0.85), (80, 0, -28), fill_e, 4.0, (0.88, 0.93, 1.0), size_y=2.4, visible_camera=False)
    add_area_light(scene, "BackGlow", (0.0, 3.2, 1.8), (54, 0, 180), back_e, 5.0, rim_accent, size_y=2.0, visible_camera=False)

    if framing == "macro":
        # Close dramatic 3/4 angle showcasing beveled metallic corner + glowing screen UI without flat cropping.
        start_loc, end_loc, target_loc, lens = (-3.15, -4.25, 1.12), (-2.40, -3.85, 0.78), (-0.72, 0.0, 0.24), 46.0
    elif framing == "wide":
        # Wide architectural studio showcase showing full floating device + expansive floor reflection.
        start_loc, end_loc, target_loc, lens = (-2.10, -8.80, 0.90), (0.65, -7.85, 0.40), (0.0, 0.0, -0.18), 36.0
    else:
        # "hero": full beveled 16:9 chassis + screen + soft floor reflection framed at ~60-65% frame height.
        start_loc, end_loc, target_loc, lens = (-1.55, -6.75, 0.55), (0.45, -6.15, 0.25), (0.0, 0.0, -0.10), 42.0

    add_animated_camera(
        scene,
        start_loc,
        end_loc,
        cfg["frameStart"],
        cfg["frameEnd"],
        target_loc,
        lens=lens,
    )
    return scene


def build_filmic_grade(scene, cfg):
    clear_scene()
    scene = bpy.context.scene
    input_path = cfg.get("inputPath")
    if not input_path or not os.path.isfile(input_path):
        raise RuntimeError(f"filmic-grade requires an existing --input video; got: {input_path}")

    scene.render.use_compositing = True
    # Blender 5.0+ uses scene.compositing_node_group + ShaderNodeMix; Blender 4.x uses scene.node_tree + CompositorNodeMixRGB.
    is_blender_5 = bpy.app.version >= (5, 0, 0)
    if is_blender_5:
        nt = bpy.data.node_groups.new("BayaanFilmicCompositor", "CompositorNodeTree")
        scene.compositing_node_group = nt
        nt.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        out_node = nt.nodes.new("NodeGroupOutput")
    else:
        scene.use_nodes = True
        nt = scene.node_tree
        nt.nodes.clear()
        out_node = nt.nodes.new("CompositorNodeComposite")

    img = bpy.data.images.load(input_path, check_existing=True)
    img_node = nt.nodes.new("CompositorNodeImage")
    img_node.image = img
    if getattr(img, "source", None) == "MOVIE":
        img_user = getattr(img_node, "image_user", img_node)
        frame_start = int(cfg["frameStart"])
        frame_end = int(cfg["frameEnd"])
        if hasattr(img_user, "frame_duration"):
            img_user.frame_duration = frame_end - frame_start + 1
        if hasattr(img_user, "frame_start"):
            img_user.frame_start = frame_start
        if hasattr(img_user, "frame_offset"):
            img_user.frame_offset = frame_start - 1
        if hasattr(img_user, "use_auto_refresh"):
            img_user.use_auto_refresh = True

    scale_node = nt.nodes.new("CompositorNodeScale")
    set_prop_or_socket(scale_node, "space", "Type", "RENDER_SIZE")
    set_prop_or_socket(scale_node, "frame_method", "Frame Type", "FIT")
    nt.links.new(img_node.outputs["Image"], scale_node.inputs["Image"])
    current_socket = scale_node.outputs["Image"]

    bloom = float(cfg.get("bloom") or 0.0)
    if bloom > 0.0:
        glare = nt.nodes.new("CompositorNodeGlare")
        set_prop_or_socket(glare, "glare_type", "Type", "FOG_GLOW")
        set_prop_or_socket(glare, "quality", "Quality", "HIGH")
        if hasattr(glare, "inputs") and "Strength" in glare.inputs:
            # Blender 4.4+/5.0 uses 0..1 Strength socket instead of legacy -1..1 mix.
            glare.inputs["Strength"].default_value = max(0.0, min(1.0, bloom))
        else:
            set_prop_or_socket(glare, "mix", "Mix", max(-1.0, min(1.0, -1.0 + bloom * 1.4)))
        set_prop_or_socket(glare, "threshold", "Threshold", max(0.2, 1.15 - bloom * 0.65))
        nt.links.new(current_socket, glare.inputs["Image"])
        current_socket = glare.outputs["Image"]

    dispersion = float(cfg.get("dispersion") or 0.0)
    if dispersion > 0.0:
        lens = nt.nodes.new("CompositorNodeLensdist")
        set_prop_or_socket(lens, "use_fit", "Fit", True)
        set_prop_or_socket(lens, None, "Dispersion", dispersion)
        nt.links.new(current_socket, lens.inputs["Image"])
        current_socket = lens.outputs["Image"]

    vignette = float(cfg.get("vignette") or 0.0)
    if vignette > 0.0:
        mask = nt.nodes.new("CompositorNodeEllipseMask")
        if hasattr(mask, "inputs") and "Size" in mask.inputs:
            mask.inputs["Size"].default_value = (0.92, 0.92)
        else:
            mask.width = 0.92
            mask.height = 0.92

        blur = nt.nodes.new("CompositorNodeBlur")
        if hasattr(blur, "use_relative"):
            blur.use_relative = True
            blur.factor_x = 22.0
            blur.factor_y = 22.0
        elif hasattr(blur, "inputs") and "Size" in blur.inputs:
            blur.inputs["Size"].default_value = (float(cfg["width"]) * 0.22, float(cfg["height"]) * 0.22)

        nt.links.new(mask.outputs["Mask"], blur.inputs["Image"])
        vig_strength = max(0.0, min(1.0, vignette))
        if is_blender_5:
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = vig_strength
            rgba_a = next(s for s in mix.inputs if s.name == "A" and getattr(s, "type", "") == "RGBA")
            rgba_b = next(s for s in mix.inputs if s.name == "B" and getattr(s, "type", "") == "RGBA")
            rgba_out = next(s for s in mix.outputs if s.name == "Result" and getattr(s, "type", "") == "RGBA")
            nt.links.new(current_socket, rgba_a)
            nt.links.new(blur.outputs["Image"], rgba_b)
            current_socket = rgba_out
        else:
            mix = nt.nodes.new("CompositorNodeMixRGB")
            mix.blend_type = "MULTIPLY"
            mix.inputs["Fac"].default_value = vig_strength
            nt.links.new(current_socket, mix.inputs[1])
            nt.links.new(blur.outputs["Image"], mix.inputs[2])
            current_socket = mix.outputs["Image"]

    nt.links.new(current_socket, out_node.inputs[0])
    # Minimal camera so Blender's animation loop always executes compositor output cleanly.
    cam_data = bpy.data.cameras.new("CompCamera")
    cam_obj = bpy.data.objects.new("CompCamera", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return scene


def main():
    cfg = parse_config()
    mode = cfg["mode"]
    scene = bpy.context.scene

    if mode == "preset":
        preset = cfg.get("preset")
        is_draft = bool(cfg.get("draft"))
        requested_engine = cfg.get("renderEngine") or cfg.get("engine") or "cycles"
        if preset == "title-3d":
            scene = build_title_3d(scene, cfg)
            set_render_engine(scene, requested_engine, cfg.get("samples", 32), cfg.get("device", "auto"), draft=is_draft)
        elif preset == "device-stage":
            scene = build_device_stage(scene, cfg)
            set_render_engine(scene, requested_engine, cfg.get("samples", 32), cfg.get("device", "auto"), draft=is_draft)
        elif preset == "filmic-grade":
            scene = build_filmic_grade(scene, cfg)
            set_render_engine(scene, "cycles", 1, "cpu", force_cycles_cpu=True)
        else:
            raise RuntimeError(f"Unknown preset: {preset}")
        set_color_management(scene, cfg.get("look") or "agx")
        if preset == "filmic-grade" and cfg.get("exposure") is not None and hasattr(scene.view_settings, "exposure"):
            scene.view_settings.exposure = float(cfg["exposure"])
    elif mode == "blend":
        is_draft = bool(cfg.get("draft"))
        requested_engine = cfg.get("renderEngine") or cfg["engine"]
        if requested_engine != "auto":
            set_render_engine(scene, requested_engine, cfg.get("samples"), cfg.get("device"), draft=is_draft)
        elif cfg.get("samples") is not None or cfg.get("device") is not None or is_draft:
            apply_samples_and_device(scene, cfg.get("samples"), cfg.get("device"), draft=is_draft)
        if cfg.get("look"):
            set_color_management(scene, cfg["look"])
    else:
        raise RuntimeError(f"Unsupported driver mode: {mode}")

    configure_output(scene, cfg)
    try:
        bpy.ops.render.render(animation=True)
    except RuntimeError as exc:
        msg = str(exc).lower()
        if scene.render.engine != "CYCLES" and any(k in msg for k in ("display", "opengl", "egl", "vulkan", "ghost", "gpu")):
            set_render_engine(scene, "cycles", cfg.get("samples", 32), cfg.get("device", "auto"), draft=bool(cfg.get("draft")))
            configure_output(scene, cfg)
            bpy.ops.render.render(animation=True)
        else:
            raise


if __name__ == "__main__":
    main()
`;
