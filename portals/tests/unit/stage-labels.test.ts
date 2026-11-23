/**
 * Task 8.14 (P2-11): the words the case page uses for a stage and for a visit's groups of stages.
 *
 * The case page had its own map of nine stage names and showed the raw key for the five v2 stages it
 * lacked ("presenting_complaint", "social_history", …); the print sheet and the detail view used a
 * second, complete map. There is one map now, and a test that reads the server's list of stage types
 * so a type added later without a label fails here. A visit's stages are grouped by the plan item
 * they belong to: the group of stages that belong to none was headed "Unlinked Stages".
 *
 * Pure: no component is rendered.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  removeStageText,
  STAGE_LABEL,
  stageLabel,
  UNLINKED_GROUP_TITLE,
  visitGroupTitle,
} from '@/features/patient-cases/stage-labels'
import { withoutComments } from './_source-scan'

/** The stage types the server accepts, read from its source (`VALID_STAGE_TYPES`). */
function serverStageTypes(): string[] {
  const path = resolve(__dirname, '../../../backend/src/routes/patient-cases.ts')
  const code = withoutComments(readFileSync(path, 'utf8'))
  const list = /const VALID_STAGE_TYPES = \[([\s\S]*?)\] as const/.exec(code)
  if (!list)
    throw new Error('VALID_STAGE_TYPES was not found in backend/src/routes/patient-cases.ts')
  return [...list[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1])
}

describe('stageLabel', () => {
  it('every stage type the server accepts (`backend/src/routes/patient-cases.ts:29-50`) has a plain label', () => {
    const types = serverStageTypes()
    // The scan itself must see the list, or this test would pass over nothing.
    expect(types.length).toBeGreaterThanOrEqual(15)
    for (const wanted of ['presenting_complaint', 'social_history', 'estimate', 'review']) {
      expect(types).toContain(wanted)
    }

    const missing = types.filter((type) => !STAGE_LABEL[type])
    expect(missing).toEqual([])
    for (const type of types) {
      expect(stageLabel(type)).toBe(STAGE_LABEL[type])
      expect(stageLabel(type)).not.toContain('_')
    }
  })

  it('names the five v2 stages the case page used to show as raw keys', () => {
    expect(stageLabel('presenting_complaint')).toBe('Presenting Complaint')
    expect(stageLabel('history_of_presenting_complaint')).toBe('History of Presenting Complaints')
    expect(stageLabel('past_medical_surgical_history')).toBe('Past Medical & Surgical History')
    expect(stageLabel('drug_history_allergies')).toBe('Drug History & Allergies')
    expect(stageLabel('social_history')).toBe('Social History')
    expect(stageLabel('estimate')).toBe('Estimate')
  })

  it('an unknown key reads as words', () => {
    expect(stageLabel('some_new_stage')).toBe('Some New Stage')
    expect(stageLabel('x_ray_note')).toBe('X Ray Note')
    expect(stageLabel('medication')).toBe('Medication')
    expect(stageLabel('')).toBe('')
    expect(stageLabel('some_new_stage')).not.toContain('_')
  })
})

describe('removeStageText', () => {
  const BASE =
    'This takes the stage off the case. The system keeps a record of who removed it and when.'

  it('says what a soft delete does, and only that, for any stage', () => {
    for (const type of ['review', 'examination', 'treatment_plan', undefined]) {
      expect(removeStageText(type)).toBe(BASE)
    }
    expect(BASE).not.toMatch(/permanent/i)
  })

  it('adds that the stock taken is not put back for a prescription stage', () => {
    expect(removeStageText('prescription')).toBe(
      `${BASE} Stock already taken for it is not put back.`
    )
  })
})

describe('visitGroupTitle', () => {
  it('a lone plan-less group has no heading', () => {
    expect(visitGroupTitle({ planItemId: null }, false)).toBeNull()
  })

  it("a plan-less group beside a linked one is titled 'Notes not tied to a treatment'", () => {
    expect(visitGroupTitle({ planItemId: null }, true)).toBe('Notes not tied to a treatment')
    expect(UNLINKED_GROUP_TITLE).toBe('Notes not tied to a treatment')
  })

  it("a group tied to a plan item is headed by the item's name, alone or beside others", () => {
    expect(visitGroupTitle({ planItemId: 'pi-1', title: 'Root canal' }, true)).toBe('Root canal')
    expect(visitGroupTitle({ planItemId: 'pi-1', title: 'Root canal' }, false)).toBe('Root canal')
  })

  it('a group tied to an item whose name is not known is still a treatment, not "unlinked"', () => {
    expect(visitGroupTitle({ planItemId: 'pi-gone' }, true)).toBe('Treatment')
    expect(visitGroupTitle({ planItemId: 'pi-gone', title: '  ' }, false)).toBe('Treatment')
  })

  it('never says "Unlinked"', () => {
    for (const linked of [true, false]) {
      expect(visitGroupTitle({ planItemId: null }, linked) ?? '').not.toMatch(/unlinked/i)
    }
  })
})
