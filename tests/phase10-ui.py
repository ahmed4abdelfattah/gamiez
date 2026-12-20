from pathlib import Path
import runpy

runpy.run_path(str(Path(__file__).with_name('phase20-ui.py')),init_globals={'title':'phase10'})
