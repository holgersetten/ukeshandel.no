import { performance } from 'node:perf_hooks';
import loadHighs, { type Highs, type ModelData } from 'highs';
import { mealPlannerConfig } from '../config/mealPlanner';
import type { Planner } from './Planner';
import { buildMilpModel } from './milpModel';
import type { PlanEvaluation, PlanEvaluationOptions } from './planEvaluation';
import { planCostLimit } from './plannerSearch';
import type { PlannerInput } from './types';

export interface MilpPlannerOptions extends PlanEvaluationOptions {
  /** Shared solver time budget for both stages, in seconds. */
  timeLimitSeconds?: number;
}

export interface MilpPlan extends PlanEvaluation {
  solverStatus: 'optimal' | 'feasible';
  minimumCost: number | null;
  costLimit: number | null;
}

type NoSolutionReason = 'infeasible' | 'time-limit' | 'solver-stopped';
export type MilpResult = MilpPlan | { solverStatus: 'no-solution'; reason: NoSolutionReason };

export class MilpNoSolutionError extends Error {
  readonly solverStatus = 'no-solution';

  constructor(readonly reason: NoSolutionReason) {
    super(`HiGHS fant ingen brukbar ukesplan (${reason}).`);
    this.name = 'MilpNoSolutionError';
  }
}

let highsPromise: ReturnType<typeof loadHighs> | undefined;

export class MilpPlanner implements Planner {
  constructor(private readonly options: MilpPlannerOptions = {}) {}

  async plan(input: Readonly<PlannerInput>): Promise<MilpPlan> {
    const result = await this.solve(input);
    if (result.solverStatus === 'no-solution') throw new MilpNoSolutionError(result.reason);
    return result;
  }

  async solve(input: Readonly<PlannerInput>): Promise<MilpResult> {
    const {timeLimitSeconds = mealPlannerConfig.milpTimeLimitSeconds, ...options} = this.options;
    if (!Number.isFinite(timeLimitSeconds) || timeLimitSeconds < 0) {
      throw new RangeError('Tidsgrensen må være endelig og ikke-negativ.');
    }
    const problem = buildMilpModel(input,options);
    if (!problem) return {solverStatus:'no-solution',reason:'infeasible'};
    if (timeLimitSeconds === 0) return {solverStatus:'no-solution',reason:'time-limit'};
    const highs = await (highsPromise ??= loadHighs());
    const {modelStatus} = highs.constants;
    const deadline = performance.now() + timeLimitSeconds * 1000;
    const timeLeft = () => Math.max(0,(deadline - performance.now()) / 1000);
    const first = this.runStage(highs,problem.modelData(highs.infinity),timeLeft());
    const baseline = first.values && problem.materialize(first.values);
    if (!baseline) {
      const reason = first.status === modelStatus.infeasible ? 'infeasible'
        : first.status === modelStatus.timeLimit ? 'time-limit' : 'solver-stopped';
      return {solverStatus:'no-solution',reason};
    }
    if (first.status !== modelStatus.optimal) {
      return {...baseline,solverStatus:'feasible',minimumCost:null,costLimit:null};
    }

    const minimumCost = baseline.offerCost + baseline.estimatedCost;
    const costLimit = planCostLimit(baseline);
    const second = this.runStage(highs,problem.modelData(highs.infinity,costLimit),timeLeft(),first.values);
    const candidate = second.values && problem.materialize(second.values,costLimit);
    const best = candidate && candidate.objectiveValue! <= baseline.objectiveValue! ? candidate : baseline;
    return {...best,minimumCost,costLimit,solverStatus:candidate === best && second.status === modelStatus.optimal ? 'optimal' : 'feasible'};
  }

  protected runStage(highs: Highs, data: ModelData, seconds: number, start?: Float64Array) {
    const emptyWithPlan = data.numCols === 0;
    if (emptyWithPlan) return {status:highs.constants.modelStatus.optimal,values:new Float64Array()};
    if (seconds <= 0) return {status:highs.constants.modelStatus.timeLimit,values:undefined};
    const model = highs.createModel(data);
    try {
      model.options.set('output_flag',false);
      model.options.set('time_limit',seconds);
      model.options.set('mip_rel_gap',0);
      model.options.set('mip_abs_gap',0);
      model.options.set('mip_feasibility_tolerance',1e-8);
      if (start) model.setSolution({colValue:start});
      const {modelStatus:status} = model.run();
      const values = model.info.get('primal_solution_status') === highs.constants.solutionStatus.feasible
        ? model.getSolution().colValue
        : undefined;
      return {status,values};
    } finally { model.dispose(); }
  }
}
