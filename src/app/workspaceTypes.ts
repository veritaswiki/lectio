export type WorkspaceMode = 'read' | 'whiteboard' | 'memory' | 'lexicon' | 'system';
export type MemorySubMode = 'stream' | 'observatory' | 'topology' | 'planner' | 'library';
export type CardOpenMode = 'read' | 'edit';
export type SystemTab = 'appearance' | 'layout' | 'reading' | 'engine' | 'data' | 'account' | 'admin' | 'modules';
export type SystemDataSubTab = 'vault' | 'sync';
export type MarginTab = 'extracts' | 'vocab' | 'note' | 'outline';

export interface ReviewScope {
  id: string;
  title: string;
  kind?: 'branch' | 'subset' | 'random_branch' | 'neural';
  cardIds?: string[];
  topicIds?: string[];
}
