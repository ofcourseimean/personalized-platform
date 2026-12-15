export function studentAssignments(): Promise<
  {error:'login'|'invalid'} |
  {accountKey:string;courses:number;failed:number;rows:import('../src/domain/assignments/reconcile').AssignmentObservation[]}
>
export function assignmentListRequest(request:{method():string;resourceType():string;url():string}): boolean
