"""Copy Python runtime and bundled distribution notices into the installer."""

from importlib.metadata import distribution
from pathlib import Path
import shutil
import sys

dest = Path(sys.argv[1])
dest.mkdir(parents=True, exist_ok=True)
shutil.copyfile(Path(sys.base_prefix) / "LICENSE.txt", dest / "CPython-LICENSE.txt")

for name in (
    "certifi", "charset-normalizer", "GPUtil", "idna", "numpy", "psutil",
    "PyInstaller", "pywin32", "requests", "setuptools", "urllib3", "WMI",
):
    package = distribution(name)
    notice_dir = dest / name
    notice_dir.mkdir(exist_ok=True)
    for file in package.files or ():
        if file.parts[0].endswith(".dist-info") and file.name.lower().startswith(
            ("license", "licence", "copying", "notice")
        ):
            target = notice_dir.joinpath(*file.parts[1:])
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(package.locate_file(file), target)
