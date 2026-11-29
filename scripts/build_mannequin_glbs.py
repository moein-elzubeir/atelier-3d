#!/usr/bin/env python3
"""
Builds meter-scale binary glTF 2.0 (.glb) mannequin assets from MakeHuman v1.3.0
CC0-1.0 Universal base.obj and macrodetail morph targets.

Output:
  public/models/mannequin-feminine.glb
  public/models/mannequin-masculine.glb
  public/models/mannequin-neutral.glb
"""

import json
import math
import os
import struct
import sys
from pathlib import Path

KEEP_GROUPS = {"body", "helper-l-eye", "helper-r-eye"}


def parse_obj(obj_path: Path):
    vertices = []
    faces = []  # list of (i0, i1, i2) 0-based vertex indices
    current_group = None

    with obj_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("v "):
                parts = line.split()
                vertices.append([float(parts[1]), float(parts[2]), float(parts[3])])
            elif line.startswith("g "):
                current_group = line[2:].strip()
            elif line.startswith("f "):
                if current_group not in KEEP_GROUPS:
                    continue
                tokens = line[2:].split()
                v_idx = []
                for tok in tokens:
                    idx_str = tok.split("/")[0]
                    idx = int(idx_str)
                    v_idx.append(idx - 1 if idx > 0 else len(vertices) + idx)
                # Fan triangulate quads/ngons
                for k in range(1, len(v_idx) - 1):
                    faces.append((v_idx[0], v_idx[k], v_idx[k + 1]))

    return vertices, faces


def load_target(target_path: Path):
    deltas = {}
    with target_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split()
            if len(parts) < 4:
                continue
            idx = int(parts[0])
            deltas[idx] = (float(parts[1]), float(parts[2]), float(parts[3]))
    return deltas


def build_morphed_mesh(base_verts, faces, weighted_targets, target_height_m: float):
    # Copy base vertices and apply weighted MakeHuman targets
    verts = [[v[0], v[1], v[2]] for v in base_verts]
    for target, weight in weighted_targets:
        for idx, (dx, dy, dz) in target.items():
            if 0 <= idx < len(verts):
                verts[idx][0] += dx * weight
                verts[idx][1] += dy * weight
                verts[idx][2] += dz * weight

    # Remap to compact vertex array used strictly by kept faces
    used_map = {}
    compact_verts = []
    compact_indices = []
    for a, b, c in faces:
        for orig in (a, b, c):
            mapped = used_map.get(orig)
            if mapped is None:
                mapped = len(compact_verts)
                used_map[orig] = mapped
                compact_verts.append(verts[orig])
            compact_indices.append(mapped)

    # Normalize to real-world meters: feet at y=0, centered X, scaled to target_height_m
    xs = [v[0] for v in compact_verts]
    ys = [v[1] for v in compact_verts]
    zs = [v[2] for v in compact_verts]
    min_y, max_y = min(ys), max(ys)
    raw_h = max(1e-5, max_y - min_y)
    scale = target_height_m / raw_h
    mid_x = 0.5 * (min(xs) + max(xs))
    # Center torso Z gently around 0 using torso vertices (middle height band)
    torso_zs = [
        v[2]
        for v in compact_verts
        if min_y + raw_h * 0.45 <= v[1] <= min_y + raw_h * 0.72 and abs(v[0] - mid_x) < raw_h * 0.14
    ]
    mid_z = (sum(torso_zs) / len(torso_zs)) if torso_zs else 0.5 * (min(zs) + max(zs))

    norm_verts = [
        [(v[0] - mid_x) * scale, (v[1] - min_y) * scale, (v[2] - mid_z) * scale]
        for v in compact_verts
    ]

    # Compute smooth area-weighted vertex normals
    normals = [[0.0, 0.0, 0.0] for _ in norm_verts]
    for i in range(0, len(compact_indices), 3):
        ia, ib, ic = compact_indices[i], compact_indices[i + 1], compact_indices[i + 2]
        ax, ay, az = norm_verts[ia]
        bx, by, bz = norm_verts[ib]
        cx, cy, cz = norm_verts[ic]
        ux, uy, uz = bx - ax, by - ay, bz - az
        vx, vy, vz = cx - ax, cy - ay, cz - az
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        for idx in (ia, ib, ic):
            normals[idx][0] += nx
            normals[idx][1] += ny
            normals[idx][2] += nz

    for n in normals:
        length = math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
        if length > 1e-8:
            n[0] /= length
            n[1] /= length
            n[2] /= length
        else:
            n[0], n[1], n[2] = 0.0, 1.0, 0.0

    # Generate simple normalized spherical-cylindrical UVs in [0, 1]
    uvs = []
    for x, y, z in norm_verts:
        u = (math.atan2(x, z) / (2 * math.pi)) + 0.5
        v = max(0.0, min(1.0, y / target_height_m))
        uvs.append([max(0.0, min(1.0, u)), v])

    return norm_verts, normals, uvs, compact_indices


def write_glb(out_path: Path, verts, normals, uvs, indices, mesh_name: str):
    pos_bytes = b"".join(struct.pack("<3f", *v) for v in verts)
    norm_bytes = b"".join(struct.pack("<3f", *n) for n in normals)
    uv_bytes = b"".join(struct.pack("<2f", *uv) for uv in uvs)
    use_u16 = len(verts) < 65535
    idx_fmt = "<H" if use_u16 else "<I"
    idx_comp_type = 5123 if use_u16 else 5125
    idx_bytes = b"".join(struct.pack(idx_fmt, i) for i in indices)

    def pad4(b: bytes) -> bytes:
        rem = len(b) % 4
        return b if rem == 0 else b + b"\x00" * (4 - rem)

    pos_bytes = pad4(pos_bytes)
    norm_bytes = pad4(norm_bytes)
    uv_bytes = pad4(uv_bytes)
    idx_bytes = pad4(idx_bytes)

    off_pos = 0
    off_norm = off_pos + len(pos_bytes)
    off_uv = off_norm + len(norm_bytes)
    off_idx = off_uv + len(uv_bytes)
    bin_chunk = pos_bytes + norm_bytes + uv_bytes + idx_bytes

    xs = [v[0] for v in verts]
    ys = [v[1] for v in verts]
    zs = [v[2] for v in verts]

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "Atelier 3D MakeHuman CC0 Mannequin Compiler",
            "copyright": "CC0-1.0 Universal (MakeHuman v1.3.0 base mesh & macrodetail targets)",
        },
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": mesh_name}],
        "meshes": [
            {
                "name": mesh_name,
                "primitives": [
                    {
                        "attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2},
                        "indices": 3,
                        "mode": 4,
                    }
                ],
            }
        ],
        "buffers": [{"byteLength": len(bin_chunk)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": off_pos, "byteLength": len(verts) * 12, "target": 34962},
            {"buffer": 0, "byteOffset": off_norm, "byteLength": len(normals) * 12, "target": 34962},
            {"buffer": 0, "byteOffset": off_uv, "byteLength": len(uvs) * 8, "target": 34962},
            {
                "buffer": 0,
                "byteOffset": off_idx,
                "byteLength": len(indices) * (2 if use_u16 else 4),
                "target": 34963,
            },
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": len(verts),
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            },
            {"bufferView": 1, "componentType": 5126, "count": len(normals), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": len(uvs), "type": "VEC2"},
            {"bufferView": 3, "componentType": idx_comp_type, "count": len(indices), "type": "SCALAR"},
        ],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunk)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_len))
        f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
        f.write(json_bytes)
        f.write(struct.pack("<I4s", len(bin_chunk), b"BIN\x00"))
        f.write(bin_chunk)


def main():
    scratch = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])

    base_verts, faces = parse_obj(scratch / "base.obj")
    print(f"Parsed base.obj: {len(base_verts)} total verts, {len(faces)} kept triangles")

    fem_targets = [
        (load_target(scratch / "african-female-young.target"), 1 / 3),
        (load_target(scratch / "asian-female-young.target"), 1 / 3),
        (load_target(scratch / "caucasian-female-young.target"), 1 / 3),
    ]
    male_targets = [
        (load_target(scratch / "african-male-young.target"), 1 / 3),
        (load_target(scratch / "asian-male-young.target"), 1 / 3),
        (load_target(scratch / "caucasian-male-young.target"), 1 / 3),
    ]
    neutral_targets = [(t, w * 0.5) for t, w in fem_targets] + [(t, w * 0.5) for t, w in male_targets]

    specs = [
        ("mannequin-feminine.glb", fem_targets, 1.68),
        ("mannequin-masculine.glb", male_targets, 1.81),
        ("mannequin-neutral.glb", neutral_targets, 1.74),
    ]

    for filename, targets, height_m in specs:
        verts, normals, uvs, indices = build_morphed_mesh(base_verts, faces, targets, height_m)
        out_path = out_dir / filename
        write_glb(out_path, verts, normals, uvs, indices, filename.replace(".glb", ""))
        xs = [v[0] for v in verts]
        ys = [v[1] for v in verts]
        zs = [v[2] for v in verts]
        size_kb = out_path.stat().st_size / 1024
        print(
            f"Wrote {filename}: {len(verts)} verts, {len(indices)//3} tris, "
            f"X=[{min(xs):.3f},{max(xs):.3f}] Y=[{min(ys):.3f},{max(ys):.3f}] Z=[{min(zs):.3f},{max(zs):.3f}], "
            f"{size_kb:.1f} KB"
        )


if __name__ == "__main__":
    main()
