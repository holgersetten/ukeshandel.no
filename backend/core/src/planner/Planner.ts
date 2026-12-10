import type { PlannerInput, WeeklyPlan } from './types';

/** Shared contract for GreedyPlanner, MilpPlanner and BruteForcePlanner. */
export interface Planner {
  plan(input: Readonly<PlannerInput>): Promise<WeeklyPlan>;
}
