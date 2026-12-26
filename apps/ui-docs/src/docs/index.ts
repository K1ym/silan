import type { AtomDocMeta } from "../components/AtomicDocStage.tsx";
import type {
  AdvancedAtomRouteId,
  AiAtomRouteId,
  FormSettingsAtomRouteId,
  GeneralAtomRouteId,
  NavigationAtomRouteId,
} from "../nav-catalog.ts";
import { AI_AND_ADVANCED_ATOM_DOCS } from "./atom-docs-ai-advanced.ts";
import { GENERAL_AND_NAV_ATOM_DOCS } from "./atom-docs-general.ts";
import { V26_ATOM_DOCS } from "./atom-docs-v26.ts";

export type AtomRouteId =
  | GeneralAtomRouteId
  | FormSettingsAtomRouteId
  | NavigationAtomRouteId
  | AiAtomRouteId
  | AdvancedAtomRouteId;

export const ALL_ATOM_DOCS: Record<AtomRouteId, AtomDocMeta> = {
  ...GENERAL_AND_NAV_ATOM_DOCS,
  ...AI_AND_ADVANCED_ATOM_DOCS,
  ...V26_ATOM_DOCS,
};

export function getAtomDoc(route: AtomRouteId): AtomDocMeta {
  return ALL_ATOM_DOCS[route];
}
