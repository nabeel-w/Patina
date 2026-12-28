# Fills an STL with tetrahedra, using fTetWild (MPL-2.0) from the pytetwild package. Only for Patina.CrossCheck.
# Usage: python -I mesh.py part.stl tets.bin <edge length in mm> <most distance from the surface in mm>
# It loads the compiled part of pytetwild by itself, because the package also wants a large drawing library.
import glob
import importlib.util
import os
import sys
import sysconfig

import numpy as np

stl, out, edge, away = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
packages = sysconfig.get_paths()["platlib"]
for folder in glob.glob(os.path.join(packages, "pytetwild.libs")):
    if hasattr(os, "add_dll_directory"):
        os.add_dll_directory(folder)
found = [it for it in glob.glob(os.path.join(packages, "pytetwild", "PyfTetWildWrapper*")) if not it.endswith(".pyi")]
if not found:
    sys.exit(f"pytetwild isn't in {packages}. Install it in a virtual environment, and use the python in there.")
spec = importlib.util.spec_from_file_location("PyfTetWildWrapper", found[0])
wild = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wild)

with open(stl, "rb") as file:
    file.seek(80)
    count = int(np.frombuffer(file.read(4), "<u4")[0])
    triangles = np.frombuffer(file.read(), np.dtype([("normal", "<f4", 3), ("at", "<f4", (3, 3)), ("unused", "<u2")]), count)
points, faces = np.unique(triangles["at"].reshape(-1, 3), axis=0, return_inverse=True)
faces = faces.reshape(-1, 3).astype(np.uint32)
points = points.astype(np.float64)
size = float(np.linalg.norm(points.max(axis=0) - points.min(axis=0)))

nothing = (np.zeros((0, 3)), np.zeros((0, 4), np.int32), np.zeros(0))
nodes, tets = wild.tetrahedralize_mesh(
    points, faces, True, False, 0.05, edge, away / size, 10.0, False, 0, 80, 6, True, False, False, *nothing
)
with open(out, "wb") as file:
    np.array([len(nodes), len(tets)], "<i4").tofile(file)
    np.ascontiguousarray(nodes, "<f8").tofile(file)
    np.ascontiguousarray(tets, "<i4").tofile(file)
