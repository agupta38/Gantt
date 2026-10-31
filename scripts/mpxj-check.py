"""Read an MSPDI file with MPXJ (the reader behind ProjectLibre, GanttProject and many others), then reschedule it with
MPXJ's MicrosoftScheduler and compare every task's dates with the ones in the file. Run via scripts/verify-mspdi.sh."""
import sys, glob, jpype, jpype.imports

jpype.startJVM(classpath=glob.glob(sys.argv[2] + "/*.jar"))
from org.mpxj.reader import UniversalProjectReader
from org.mpxj.cpm import MicrosoftScheduler

project = UniversalProjectReader().read(sys.argv[1])
tasks = [t for t in project.getTasks() if t.getID() is not None and int(t.getID()) > 0]
links = sum(len(t.getPredecessors()) for t in tasks)
print(f"MPXJ read {len(tasks)} tasks, {links} links, {len([r for r in project.getResources() if r.getName()])} resources, "
      f"{len(project.getDefaultCalendar().getCalendarExceptions())} calendar exceptions")
written = {int(t.getUniqueID()): (str(t.getStart()), str(t.getFinish())) for t in tasks}
MicrosoftScheduler().schedule(project, project.getProjectProperties().getStartDate())
diffs = [(t.getName(), written[int(t.getUniqueID())], (str(t.getStart()), str(t.getFinish()))) for t in tasks
         if written[int(t.getUniqueID())] != (str(t.getStart()), str(t.getFinish()))]
for name, ours, theirs in diffs:
    print(f"  DIFF {name}: SimpleGantt {ours[0]} → {ours[1]}, MPXJ {theirs[0]} → {theirs[1]}")
print(f"MicrosoftScheduler: {len(tasks) - len(diffs)}/{len(tasks)} tasks have identical dates")
sys.exit(1 if diffs else 0)
