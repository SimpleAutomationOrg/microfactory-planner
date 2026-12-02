// Pick the exposed front case from the 45-degree north stack and place it
// in the assembly holder (the pocket the device is built up in).
//  - pick: approach along the case's face normal, touch, grasp, retreat the
//    same way;
//  - place: set it down BY TOUCH — the descent runs until the case meets
//    the pocket floor or whatever already lies in it. No computed drop
//    heights, so repeated runs stack correctly by construction.

import type { CellAPI, Ctx, Entry } from 'microfactory';

// what the viewer's step list shows, and the gripper the step works with
export const name = 'Pick a front case into the holder';
export const tool = 'rcup16_p0';

// standalone start: tool down above the middle of the work area
export const entry: Entry = { joints_deg: [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48] };

const CASES = [1, 2, 3, 4, 5, 6].map(i => `front_case_${i}`);
// working at the stack means being close to all of it, on purpose; the
// carry to the holder starts right beside it too
const NEAR = ['stack_north', ...CASES];
// the button plate sits 88 mm from the pocket: the descent passes close
const BESIDE_POCKET = ['button_plate'];

export default async function (cell: CellAPI, ctx: Ctx): Promise<void> {
  // ---- pick ----
  const part = ctx.nextOnStack('stack_north', CASES);
  cell.log(`picking ${part.id}`);

  // cup face parallel to the case face: 60 mm off, 10 mm off, and touching.
  // spin:'exact' is what makes the moves keep the wrist camera level.
  const above = ctx.h.suctionGrasp(part, 0.06);
  const near = ctx.h.suctionGrasp(part, 0.01);
  const touching = ctx.h.suctionGrasp(part, 0.002);

  await cell.transitTip(above, { spin: 'exact', ignore: NEAR });
  await cell.setIO('vacuum', true);
  await cell.moveTip(near, { speed: 0.2, spin: 'exact', ignore: NEAR });        // down to the part through free air
  await cell.moveTip(touching, { speed: 0.03, spin: 'exact', ignore: NEAR });   // slow only into contact: the last 8 mm
  await cell.waitMs(300);
  await cell.grasp(part.id);
  await cell.moveTip(above, { speed: 0.15, spin: 'exact', ignore: NEAR });      // gentle retreat

  // ---- place ----
  const holder = ctx.fixture('holder');

  // hang the case square over the pocket, 120 mm up
  cell.log('carry to the holder');
  await cell.transitTip(cell.heldPoseOver(holder, 0.12), { spin: 'exact', ignore: NEAR });

  // down to just above the pocket: an ordinary move
  await cell.moveTipBy([0, 0, -0.08], { speed: 0.1, ignore: BESIDE_POCKET });

  // INTO the pocket, until it touches (the pocket rim under its edges does
  // not count). The pocket holds the case more closely than the arm places
  // it: the real robot does this part by force-guided insertion — said
  // here, on the command that does it, and shown while it runs.
  const touch = await cell.moveUntilTouch([0, 0, -1], {
    maxDist: 0.06, speed: 0.04, ignore: BESIDE_POCKET,
    real: { use: 'force-guided insertion', why: 'the case fits the holder pocket more closely than the arm positions it' },
  });
  if (!touch.item) throw new Error('set-down found nothing to land on');

  await cell.release();
  await cell.setIO('vacuum', false);
  cell.log(`case set down on ${touch.item}`);
  await cell.moveTipBy([0, 0, 0.1], { speed: 0.2, ignore: BESIDE_POCKET });
}
