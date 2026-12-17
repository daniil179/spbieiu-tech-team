export type Role = 'student' | 'teacher';
export type AccountRole = Role | 'admin';
export type Profile = {
  fullName: string; faculty: string; course: string; skills: string[];
  portfolio: string; links: string[]; freeHours?: number; emailEnabled?: boolean;
};
export type User = { id: number; email: string; role: AccountRole; profile: Profile };
export type ProposalStatus = 'draft' | 'review' | 'revision' | 'accepted' | 'rejected';
export const proposalStatuses: Record<ProposalStatus, string> = {
  draft: 'Черновик', review: 'На проверке', revision: 'На доработке', accepted: 'Принято', rejected: 'Отклонено'
};
export const taskStatuses = { todo: 'К выполнению', doing: 'В работе', done: 'Готово' } as const;
export type TaskStatus = keyof typeof taskStatuses;
export const proposalLabels = {
  title: 'Название', description: 'Описание', goals: 'Цели', requirements: 'Требования',
  stack: 'Стек', due: 'Срок', outcome: 'Ожидаемый результат', roles: 'Нужные роли в команде'
} as const;
export type ProposalFields = Record<keyof typeof proposalLabels, string>;
export const emptyProposal: ProposalFields = {
  title: '', description: '', goals: '', requirements: '', stack: '', due: '', outcome: '', roles: ''
};
export type Proposal = {
  id: number; fields: ProposalFields; status: ProposalStatus; decision: string;
  updatedAt: string; projectId: number | null;
};
export type Limits = { maxFiles: number; maxBytes: number };
export type Attachment = { id: number; name: string; mime: string; size: number };
export type ProposalDetail = Proposal & { attachments: Attachment[]; limits: Limits };

export type Stage = { id: number; title: string; due: string; done: 0 | 1 };
export type Milestone = Stage & { stageId: number };
export type Task = { id: number; stageId: number; title: string; due: string | null; status: TaskStatus };
export type Reminder = { id: number; title: string; due: string; kind: 'stage' | 'milestone' | 'task'; overdue: boolean };
type ProjectProgress = {
  id: number; title: string; proposalId: number; due: string | null; done: number; percent: number;
  currentStage: Stage | null; nextTask: Task | null; taskStageTitle: string | null;
  nextMilestone: Milestone | null; nextDue: string | null; reminders: Reminder[];
};
export type ProjectSummary = ProjectProgress & { taskCount: number; proposalStatus: ProposalStatus; decision: string; decisionAt: string };
export type Report = { stageId: number; description: string; repository: string; demo: string; updatedAt: string };
export type Project = ProjectProgress & {
  reminderDays: number;
  stages: Stage[]; milestones: Milestone[]; tasks: Task[]; reports: Report[];
  activity: { id: number; actor: string; message: string; occurredAt: string }[];
};
