import {
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  isReminderStageSafe,
  placeholdersIn,
  SMS_TEMPLATE_REGISTRY,
  type SmsPlaceholder,
  unsupportedPlaceholders,
} from '@denel/utils'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  deleteQuestion,
  MAX_STAGE_HOURS,
  parseStageHours,
  STAGE_HOURS_MESSAGE,
  stageTiming,
} from '@/features/settings/lib/reminder-stage'
import {
  getAppointmentTypeReminders,
  updateAppointmentTypeReminders,
} from '@/lib/actions/appointment-type-reminders'
import { api } from '@/lib/api-client'
import { useApiMutation, useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import {
  TemplateSelectItems,
  UnavailableTemplatesNote,
} from '@/shared/components/template-select-items'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import { DeleteConfirmationDialog } from '@/shared/components/ui/delete-confirmation-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/components/ui/dialog'
import { Input } from '@/shared/components/ui/input'
import { Label } from '@/shared/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/components/ui/table'
import { Textarea } from '@/shared/components/ui/textarea'
import { useLookup } from '@/shared/hooks/use-lookup'
import { itOrThem, typedOutAsItIs } from '@/shared/utils/sms-details-copy'

type ReminderTemplate = { id: string; name: string; key?: string | null; messageTemplate: string }
type ReminderRule = {
  triggerType: 'on_booking' | 'before_appointment'
  offsetHours: number | null
  templateId: string
  isActive: boolean
  template?: ReminderTemplate
}

/** The same stage: when it is sent, and with which template. */
const sameStage = (a: ReminderRule, b: ReminderRule) =>
  a.triggerType === b.triggerType &&
  a.offsetHours === b.offsetHours &&
  a.templateId === b.templateId

/**
 * A reminder stage (and the on-booking text) fills only the free-form placeholders — first name,
 * patient name, clinic name, date, time (walk P1-33). These are the ones a template's text uses
 * beyond them: a patient would see them typed out as they are.
 */
function unfillableInAReminder(template: ReminderTemplate | undefined): string[] {
  return template ? unsupportedPlaceholders(null, template.messageTemplate) : []
}

/** The longest text a template may hold (the server refuses more: PATCH /api/reminder-templates). */
const MAX_TEMPLATE_LENGTH = 1000
const SYSTEM_TEMPLATE_KEYS: ReadonlySet<string> = new Set(Object.keys(SMS_TEMPLATE_REGISTRY))

/**
 * The details a stage's template may use: what a reminder fills AND, for a system template (one
 * with a key), what its own message fills — the same rule as the server (review M2).
 */
function detailsForStage(key: string | null | undefined): readonly SmsPlaceholder[] {
  return FREE_FORM_PLACEHOLDERS.filter(
    (p) => unsupportedPlaceholders(key, `{${p.token}}`).length === 0
  )
}

/** What a stage's template text uses that a reminder (or its own message) can't fill, as typed. */
function unfillableForStage(key: string | null | undefined, text: string) {
  const byReminder = new Set(unsupportedPlaceholders(null, text))
  const byOwnMessage = new Set(unsupportedPlaceholders(key, text))
  const names = placeholdersIn(text).filter((n) => byReminder.has(n) || byOwnMessage.has(n))
  // A system template's own message may need what a reminder can't fill (the confirmation link's
  // {url}): those are not to be removed — the stage needs another template instead.
  const keyed = !!key && SYSTEM_TEMPLATE_KEYS.has(key)
  const neededByOwnMessage = keyed ? names.filter((n) => !byOwnMessage.has(n)) : []
  return { names, neededByOwnMessage }
}

export function AppointmentRemindersSection() {
  const { rows: types } = useLookup('appointment-types', { includeInactive: true })
  const [selectedTypeId, setSelectedTypeId] = useState<string>('default')

  // Rule Dialog
  const [showRuleDialog, setShowRuleDialog] = useState(false)
  const [editingRuleIndex, setEditingRuleIndex] = useState<number | null>(null)
  const [ruleForm, setRuleForm] = useState<{
    triggerType: 'on_booking' | 'before_appointment'
    offsetHours: string
    templateId: string
  }>({
    triggerType: 'before_appointment',
    offsetHours: '24',
    templateId: '',
  })
  // The stage the question "Delete this reminder?" is about.
  const [pendingDelete, setPendingDelete] = useState<{ index: number; rule: ReminderRule } | null>(
    null
  )

  // Template Preview/Edit Dialog
  const [showTemplateDialog, setShowTemplateDialog] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<ReminderTemplate | null>(null)
  const [templateForm, setTemplateForm] = useState({ name: '', messageTemplate: '' })

  const remindersKey = (typeId: string) => ['appointment-type-reminders', typeId] as const

  const templatesQuery = useApiQuery<ReminderTemplate[]>(queryKeys.reminderTemplates.list(), () =>
    api.get<ReminderTemplate[]>('/api/reminder-templates')
  )
  const templates = templatesQuery.data ?? []
  const selectedUnfillable = unfillableInAReminder(
    templates.find((t) => t.id === ruleForm.templateId)
  )

  const rulesQuery = useApiQuery<ReminderRule[]>(remindersKey(selectedTypeId), () =>
    getAppointmentTypeReminders(selectedTypeId)
  )
  const rules = rulesQuery.data ?? []
  const isLoading = rulesQuery.isLoading

  const updateRemindersMutation = useApiMutation(
    (reminders: ReminderRule[]) => updateAppointmentTypeReminders(selectedTypeId, { reminders }),
    { invalidates: [remindersKey(selectedTypeId)] }
  )
  const updateTemplateMutation = useApiMutation(
    (vars: { id: string; data: { name: string; messageTemplate: string } }) =>
      api.patch<any>(`/api/reminder-templates/${vars.id}`, vars.data),
    { invalidates: [queryKeys.reminderTemplates.list(), remindersKey(selectedTypeId)] }
  )

  // Saving the stages REPLACES all of this type's stages with the list on screen, so nothing may
  // be added, edited or deleted while that list (or the templates it checks) is not loaded: a
  // failed load used to look like "no stages", and Add Stage then wiped the real ones (review M8).
  // Nor while a save or the read that follows it is running: a second save built from the list as
  // it was before the first landed would bring a deleted stage back (UX-3).
  const loadFailed = rulesQuery.isError || templatesQuery.isError
  const saving = updateRemindersMutation.isPending
  const refreshing = rulesQuery.isFetching && !isLoading
  const stagesLocked = loadFailed || isLoading || templatesQuery.isLoading || saving || refreshing
  const lockedReason = saving ? 'Saving the reminders…' : refreshing ? 'Updating the list…' : ''
  const retryLoad = () => {
    void rulesQuery.refetch()
    void templatesQuery.refetch()
  }

  // A "Before Appointment" stage with no usable hours is saved and then never sent (UX-1).
  const stageHours = parseStageHours(ruleForm.offsetHours)
  const hoursMissing = ruleForm.triggerType === 'before_appointment' && stageHours === null

  const handleSaveRules = async (updatedRules: ReminderRule[]) => {
    try {
      await updateRemindersMutation.mutateAsync(updatedRules)
      toast.success('Reminders updated successfully')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update reminders')
    }
  }

  const openAddRule = () => {
    setRuleForm({
      triggerType: 'before_appointment',
      offsetHours: '24',
      templateId: templates.find((t) => isReminderStageSafe(t.messageTemplate))?.id ?? '',
    })
    setEditingRuleIndex(null)
    setShowRuleDialog(true)
  }

  const openEditRule = (index: number) => {
    const r = rules[index]
    setRuleForm({
      triggerType: r.triggerType,
      // A stage saved with no usable hours opens with an empty box, and the message beside it.
      offsetHours: r.offsetHours && r.offsetHours >= 1 ? String(r.offsetHours) : '',
      templateId: r.templateId,
    })
    setEditingRuleIndex(index)
    setShowRuleDialog(true)
  }

  const saveRuleDialog = () => {
    if (saving || hoursMissing) return
    if (!ruleForm.templateId) {
      toast.error('Please select an SMS template')
      return
    }
    // A stage that already used such a template keeps it until it is changed, but is not saved
    // with it: the patient would see the details typed out as they are.
    if (selectedUnfillable.length > 0) {
      toast.error(
        `Choose another template: this one contains details a reminder can't fill (${bracedList(selectedUnfillable)}).`
      )
      return
    }

    const newRule: ReminderRule = {
      triggerType: ruleForm.triggerType,
      offsetHours: ruleForm.triggerType === 'before_appointment' ? stageHours : null,
      templateId: ruleForm.templateId,
      // The stage being edited keeps its own on/off switch (a stage that was switched off stays
      // off); a stage added now is on.
      isActive: editingRuleIndex !== null ? (rules[editingRuleIndex]?.isActive ?? true) : true,
    }

    const nextRules = [...rules]
    if (editingRuleIndex !== null) {
      nextRules[editingRuleIndex] = newRule
    } else {
      nextRules.push(newRule)
    }

    setShowRuleDialog(false)
    handleSaveRules(nextRules)
  }

  // Deleting a stage removes a patient-facing reminder with no undo, so it is asked first (UX-3).
  const confirmDeleteRule = async () => {
    if (!pendingDelete) return
    const { index, rule } = pendingDelete
    // The list may have been read again while the question was open: only the stage that was asked
    // about is deleted.
    const current = rules[index]
    if (!current || !sameStage(current, rule)) {
      toast.error('The reminders changed while you were deciding. Check the list and try again.')
      return
    }
    await handleSaveRules(rules.filter((_, i) => i !== index))
  }

  // Quick edit template feature
  const openEditTemplate = (template: ReminderTemplate) => {
    setEditingTemplate(template)
    setTemplateForm({ name: template.name, messageTemplate: template.messageTemplate })
    setShowTemplateDialog(true)
  }

  // This dialog edits the text of a stage's template. A text the template already had is never
  // refused (the walk's 24-hour stage uses the confirmation-link text: renaming it must work, the
  // fix is to re-point the stage) — it gets a calm note; a CHANGED text a stage can't fill is
  // refused, as the server does (PATCH /api/reminder-templates/:id).
  const templateKey = editingTemplate?.key ?? null
  const stageDetails = detailsForStage(templateKey)
  const { names: templateUnfillable, neededByOwnMessage } = unfillableForStage(
    templateKey,
    templateForm.messageTemplate
  )
  const templateTextChanged =
    templateForm.messageTemplate.trim() !== (editingTemplate?.messageTemplate ?? '').trim()
  const templateRefused = templateTextChanged && templateUnfillable.length > 0
  const templateIncomplete = !templateForm.name.trim() || !templateForm.messageTemplate.trim()

  let templateNotice = ''
  if (templateIncomplete) {
    templateNotice = 'A template needs a name and a text before it can be saved.'
  } else if (templateRefused) {
    const list = bracedList(templateUnfillable)
    templateNotice = neededByOwnMessage.length
      ? `A reminder stage uses this template and can't fill ${list}. Choose another template for that stage before changing this text.`
      : `A reminder can't fill ${list}: the patient would see ${itOrThem(templateUnfillable)} ${typedOutAsItIs(templateUnfillable)}. Use only ${bracedList(stageDetails.map((p) => p.token))}.`
  } else if (templateUnfillable.length > 0) {
    const list = bracedList(templateUnfillable)
    const them = itOrThem(templateUnfillable)
    const asTyped = typedOutAsItIs(templateUnfillable)
    templateNotice = neededByOwnMessage.length
      ? `A reminder can't fill ${list} in this template, so a reminder stage that uses it would send ${them} ${asTyped}. This text is right for its own message: choose another template for the stage instead.`
      : `A reminder can't fill ${list} in this template, so a reminder stage that uses it would send ${them} ${asTyped}. Remove ${them} here, or choose another template for the stage.`
  }

  const saveTemplateDialog = async () => {
    if (!editingTemplate || templateIncomplete || updateTemplateMutation.isPending) return
    if (templateRefused) {
      toast.error(`Not saved: a reminder can't fill ${bracedList(templateUnfillable)}.`)
      return
    }
    try {
      await updateTemplateMutation.mutateAsync({ id: editingTemplate.id, data: templateForm })
      toast.success('Template updated')
      setShowTemplateDialog(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'An error occurred saving the template')
    }
  }

  const deleteCopy = pendingDelete ? deleteQuestion(pendingDelete.rule) : null

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-slate-900">Appointment Reminders</h3>
        <p className="text-sm text-slate-500">
          Configure automated SMS reminders for specific appointment types.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="w-full sm:w-[300px]">
          <Label htmlFor="reminder-appointment-type" className="mb-2 block">
            Appointment Type
          </Label>
          <Select value={selectedTypeId} onValueChange={setSelectedTypeId}>
            <SelectTrigger id="reminder-appointment-type">
              <SelectValue placeholder="Select type..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default" className="font-medium">
                Default Policies (All Types)
              </SelectItem>
              {types.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.displayName || t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Reminder Stages</CardTitle>
            <CardDescription>
              {selectedTypeId === 'default'
                ? 'These reminders apply to every appointment type that has no reminders of its own.'
                : 'These reminders replace the default ones for this appointment type.'}
            </CardDescription>
          </div>
          <div className="flex items-center">
            {/* Always on the page, so a screen reader is told when a save starts and ends. */}
            <p
              aria-live="polite"
              className={cn('text-xs text-muted-foreground', lockedReason && 'mr-3')}
            >
              {lockedReason}
            </p>
            <Button
              onClick={openAddRule}
              className="gap-2"
              disabled={stagesLocked}
              title={
                stagesLocked
                  ? 'Available once the stages and templates have loaded and any save has finished'
                  : undefined
              }
            >
              <Plus className="h-4 w-4" />
              Add Stage
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loadFailed && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
            >
              <p className="text-destructive-text">
                {rulesQuery.isError
                  ? 'The reminder stages could not be loaded.'
                  : 'The SMS templates could not be loaded.'}{' '}
                Stages can't be added, edited or deleted until they load — saving now would replace
                stages you can't see.
              </p>
              <Button variant="outline" size="sm" onClick={retryLoad}>
                Try again
              </Button>
            </div>
          )}
          {isLoading ? (
            <div className="py-8 text-center text-sm text-slate-500">Loading...</div>
          ) : rulesQuery.isError ? null : rules.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500">
              {selectedTypeId === 'default'
                ? "No reminders are set up, so patients won't get appointment texts. Use Add Stage to create one."
                : 'This appointment type uses the default reminders. Use Add Stage to give it its own - they replace the default ones for this type.'}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Send</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rules.map((rule, idx) => {
                  const timing = stageTiming(rule)
                  return (
                    <TableRow key={idx}>
                      <TableCell>
                        <Badge variant="outline">
                          {rule.triggerType === 'on_booking' ? 'On Booking' : 'Before Appointment'}
                        </Badge>
                      </TableCell>
                      <TableCell
                        className={
                          timing.neverSent ? 'text-amber-700 dark:text-amber-400' : undefined
                        }
                      >
                        {timing.text}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">
                            {rule.template?.name || 'Unknown Template'}
                          </span>
                          {rule.template && (
                            <Button
                              variant="link"
                              size="sm"
                              onClick={() => openEditTemplate(rule.template!)}
                              aria-label={`Edit text of ${rule.template.name}`}
                            >
                              Edit text
                            </Button>
                          )}
                          {unfillableInAReminder(rule.template).length > 0 && (
                            <Badge
                              variant="outline"
                              className="border-amber-500/40 text-amber-700 dark:text-amber-400"
                              title={`A reminder can't fill ${bracedList(unfillableInAReminder(rule.template))}`}
                            >
                              needs details a reminder can't fill
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => openEditRule(idx)}
                          aria-label="Edit stage"
                          disabled={stagesLocked}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-red-500 hover:text-red-600"
                          onClick={() => setPendingDelete({ index: idx, rule })}
                          aria-label="Delete stage"
                          disabled={stagesLocked}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Add/Edit Rule Dialog */}
      <Dialog open={showRuleDialog} onOpenChange={setShowRuleDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingRuleIndex !== null ? 'Edit' : 'Add'} Reminder Stage</DialogTitle>
            <DialogDescription>
              Configure when to send this reminder and what template to use.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="stage-trigger-type">Trigger Type</Label>
              <Select
                value={ruleForm.triggerType}
                onValueChange={(val: any) => setRuleForm({ ...ruleForm, triggerType: val })}
              >
                <SelectTrigger id="stage-trigger-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="on_booking">On Booking (Immediate)</SelectItem>
                  <SelectItem value="before_appointment">Before Appointment</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {ruleForm.triggerType === 'before_appointment' && (
              <div className="grid gap-2">
                <Label htmlFor="stage-hours-before">Hours Before</Label>
                <Input
                  id="stage-hours-before"
                  type="number"
                  min="1"
                  max={MAX_STAGE_HOURS}
                  step="1"
                  inputMode="numeric"
                  value={ruleForm.offsetHours}
                  onChange={(e) => setRuleForm({ ...ruleForm, offsetHours: e.target.value })}
                  aria-invalid={hoursMissing || undefined}
                  aria-describedby="stage-hours-message"
                />
                {/* Always rendered, so a screen reader is told when it changes. */}
                <div id="stage-hours-message" aria-live="polite">
                  {hoursMissing && (
                    <p className="text-xs text-destructive-text">{STAGE_HOURS_MESSAGE}</p>
                  )}
                </div>
              </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="stage-template">SMS Template</Label>
              <Select
                value={ruleForm.templateId}
                onValueChange={(val) => setRuleForm({ ...ruleForm, templateId: val })}
              >
                <SelectTrigger id="stage-template" aria-describedby="stage-template-unavailable">
                  <SelectValue placeholder="Select template..." />
                </SelectTrigger>
                <SelectContent>
                  {/* A reminder fills only the free-form placeholders: a text that needs more
                      (a confirmation link's {url}, a payment's {amount}) is shown, not offered. */}
                  <TemplateSelectItems
                    templates={templates}
                    canFill={isReminderStageSafe}
                    reason="needs details a reminder can't fill"
                  />
                </SelectContent>
              </Select>
              <UnavailableTemplatesNote
                id="stage-template-unavailable"
                templates={templates}
                canFill={isReminderStageSafe}
              />
              {/* Always rendered, so a screen reader is told when it changes. */}
              <div id="stage-template-notice" role="status" aria-live="polite">
                {selectedUnfillable.length > 0 && (
                  <p className="text-xs text-destructive-text">
                    {`This template contains details a reminder can't fill: ${bracedList(selectedUnfillable)}. Choose another template, or the patient would see ${itOrThem(selectedUnfillable)} ${typedOutAsItIs(selectedUnfillable)}.`}
                  </p>
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRuleDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={saveRuleDialog}
              disabled={hoursMissing || saving}
              aria-describedby={
                ruleForm.triggerType === 'before_appointment'
                  ? 'stage-hours-message stage-template-notice'
                  : 'stage-template-notice'
              }
            >
              Save Stage
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Template Inline Dialog */}
      <Dialog open={showTemplateDialog} onOpenChange={setShowTemplateDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit SMS Template</DialogTitle>
            <DialogDescription>
              Changes here will affect ALL reminders (across all appointment types) that use this
              template.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="reminder-template-name">Template Name</Label>
              <Input
                id="reminder-template-name"
                value={templateForm.name}
                onChange={(e) => setTemplateForm({ ...templateForm, name: e.target.value })}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="reminder-template-text">Message Content</Label>
              <Textarea
                id="reminder-template-text"
                className="h-32"
                maxLength={MAX_TEMPLATE_LENGTH}
                value={templateForm.messageTemplate}
                onChange={(e) =>
                  setTemplateForm({ ...templateForm, messageTemplate: e.target.value })
                }
              />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="text-xs text-slate-500">
                  You can use: {stageDetails.map((p) => `{${p.token}}`).join(', ')}
                </p>
                <p className="text-xs tabular-nums text-slate-500">
                  {templateForm.messageTemplate.length} / {MAX_TEMPLATE_LENGTH}
                </p>
              </div>
              {/* Always rendered, so a screen reader is told when it changes, not every keystroke.
                  Red only for a changed text that would be refused; amber for a stored one. */}
              <div id="reminder-template-notice" role="status" aria-live="polite">
                {templateNotice && (
                  <p
                    className={
                      templateRefused || templateIncomplete
                        ? 'text-xs text-destructive-text'
                        : 'text-xs text-amber-700 dark:text-amber-400'
                    }
                  >
                    {templateNotice}
                  </p>
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTemplateDialog(false)}>
              Cancel
            </Button>
            <Button
              onClick={saveTemplateDialog}
              disabled={templateIncomplete || updateTemplateMutation.isPending}
              aria-describedby="reminder-template-notice"
            >
              {updateTemplateMutation.isPending ? 'Saving…' : 'Save Template'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {pendingDelete && deleteCopy && (
        <DeleteConfirmationDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingDelete(null)
          }}
          onConfirm={confirmDeleteRule}
          title={deleteCopy.title}
          description={deleteCopy.description}
          confirmLabel="Delete stage"
        />
      )}
    </div>
  )
}
