// Lift the exposed back case 5 cm straight up and hold it there:
// grasp along its face normal, pull just clear of the stack, then rise.

import type { CellAPI, Ctx, Entry } from 'microfactory';

// what the viewer's step list shows, and the gripper the step works with
export const name = 'Lift a back case 5 cm up';
export const tool = 'rcup16_p0';

// standalone start: tool down above the middle of the work area
export const entry: Entry = { joints_deg: [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48] };

const CASES = [1, 2, 3, 4, 5, 6].map(i => `back_case_${i}`);
// working at the stack means being close to all of it, on purpose
const NEAR = ['stack_south', ...CASES];

export default async function (cell: CellAPI, ctx: Ctx): Promise<void> {
  const part = ctx.nextOnStack('stack_south', CASES);
  cell.log(`lifting ${part.id}`);

  // cup face parallel to the case face, 60 mm off and then touching.
  const above = ctx.h.suctionGrasp(part, 0.06);
  const touching = ctx.h.suctionGrasp(part, 0.002);
  const clear = ctx.h.suctionGrasp(part, 0.01);

  await cell.transitTip(above, { spin: 'exact', ignore: NEAR });
  await cell.setIO('vacuum', true);
  await cell.moveTip(touching, { speed: 0.03, spin: 'exact', ignore: NEAR });  // slow into contact
  await cell.waitMs(300);
  await cell.grasp(part.id);
  await cell.moveTip(clear, { speed: 0.05, spin: 'exact', ignore: NEAR });     // break contact along the normal
  await cell.moveTipBy([0, 0, 0.05], { speed: 0.1, ignore: NEAR });            // 5 cm straight up
}
