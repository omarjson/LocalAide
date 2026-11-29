// The live archived-threads store: the sidebar hides these, the
// Archived threads settings page lists them. One $state map, so both
// update the moment a thread is archived or restored.
import {
  archiveIn,
  loadArchived,
  saveArchived,
  unarchiveIn,
  type ArchivedMap,
} from "./archivedThreads";

export const archived = $state<{ ids: ArchivedMap }>({ ids: loadArchived() });

export function isArchived(id: string): boolean {
  return id in archived.ids;
}

export function archiveThread(id: string): void {
  archived.ids = archiveIn(archived.ids, id);
  saveArchived(archived.ids);
}

export function unarchiveThread(id: string): void {
  archived.ids = unarchiveIn(archived.ids, id);
  saveArchived(archived.ids);
}
