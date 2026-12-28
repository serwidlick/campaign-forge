import {
  BookOpen,
  CalendarDays,
  Dices,
  FileText,
  Flag,
  KeyRound,
  Lightbulb,
  Map as MapIcon,
  MapPin,
  NotebookPen,
  Package,
  PawPrint,
  PenLine,
  Route,
  ScrollText,
  Swords,
  User,
  Users,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";
import { createElement } from "react";

const ICONS: Record<string, LucideIcon> = {
  arc: Route,
  session: ScrollText,
  journal: NotebookPen,
  encounter: Swords,
  note: PenLine,
  "random-table": Dices,
  theory: Lightbulb,
  character: User,
  faction: Users,
  creature: PawPrint,
  location: MapPin,
  map: MapIcon,
  item: Package,
  document: FileText,
  quest: Flag,
  event: CalendarDays,
  secret: KeyRound,
};

export function KindIcon({ kind, ...props }: LucideProps & { kind: string }) {
  return createElement(ICONS[kind] ?? BookOpen, props);
}
