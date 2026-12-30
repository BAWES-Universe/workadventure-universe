// Wire vocabulary shared with the bot server. App keys, unrecognised tools and tool output never become diagnostic dimensions.
export const REPORT_TOOLS = Object.freeze([
  'none', 'other', 'app', 'offer_app', 'use_computer', 'computer_jobs', 'pause_computer_job', 'resume_computer_job',
  'computer_job_first', 'cancel_computer_job', 'stop_computer', 'tell_computer_job', 'make_artifact', 'change_artifact',
  'read_artifact', 'list_artifacts', 'set_reminder', 'my_tasks', 'change_task', 'keep_workdays', 'set_briefing', 'set_watch',
  'set_goal', 'find_files', 'open_file', 'send_again', 'start_file_review', 'keep_review_note', 'finish_file_review', 'read_file_review',
  'make_file', 'ask_for_key', 'take_payments_on_page', 'make_brick', 'suggest_brick', 'what_i_remember', 'forget_memory',
  'read_web_page', 'read_page', 'web_search', 'search_web', 'generate_image',
]);

export function reportTool(operation: string): string {
  if (operation.startsWith('app:')) return 'app';
  return REPORT_TOOLS.includes(operation) ? operation : 'other';
}

export function reasonsFor(operation: string, failure: string): string[] {
  const tool = reportTool(operation);
  if (tool === 'use_computer' && failure === 'failed') return ['start_failed', 'stale_job', 'start_unknown', 'start_expired'];
  if (tool === 'app' && failure === 'failed') return ['app_failed', 'app_http_400', 'app_rate_limited'];
  if (tool === 'read_page' && failure === 'failed') return ['page_read_failed'];
  // A page or a file cut off at the reply's length limit has its own reason, so it is its own case
  // A page whose save nobody confirmed is its own case too: it needs checking
  const unconfirmed = tool === 'make_artifact' || tool === 'change_artifact' ? [tool + '_unconfirmed'] : [];
  if (tool === 'make_file' && failure === 'failed') return ['make_file_failed', 'make_file_cut_off'];
  if (unconfirmed.length && failure === 'failed') return [tool + '_failed', tool + '_cut_off', ...unconfirmed];
  if (unconfirmed.length && failure === 'timed_out') return [tool + '_timed_out', ...unconfirmed];
  return [tool + '_' + failure];
}

export const VERSION = /^v?\d+\.\d+\.\d+$/;
export const EVENT_KEY = /^[0-9a-f]{32}$/;
