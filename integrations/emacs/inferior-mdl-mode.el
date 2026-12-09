;;; inferior-mdl-mode.el --- Interactive MDL listener (REPL) via comint  -*- lexical-binding: t; -*-

;; Copyright (C) 2026 mdl-vscode contributors
;; SPDX-License-Identifier: MIT-0

;; Author: mdl-vscode contributors
;; Version: 0.7.1
;; Package-Requires: ((emacs "27.1"))
;; Keywords: languages, lisp, processes
;; URL: https://github.com/quaat/mdl-vscode

;;; Commentary:

;; Runs the standalone `mdl-repl' CLI (package `@mdl-tools/repl') in a comint
;; buffer.  `mdl-repl' drives a persistent MDL-Racket listener over the local
;; listener protocol; all MDL reading, compilation and evaluation happens in
;; MDL-Racket.
;;
;; One REPL runs per project (Emacs `project.el' root, falling back to the
;; buffer's directory, overridable with `mdl-repl-project-root').  The
;; listener's session root is that directory, so `:load' and MDL `FLOAD'
;; resolve relative paths against it.
;;
;; Editor commands send exact source with `:eval <JSON>' (carrying the file
;; name and starting line/column for diagnostics).  Top-level and preceding
;; forms are located with the shared MDL CST parser through
;; `mdl-repl --form-at' / `--form-before', never with Emacs Lisp sexp rules.

;;; Code:

(require 'comint)
(require 'compile)
(require 'seq)
(require 'json)
(require 'subr-x)
(require 'project nil t)
(require 'mdl-mode)

(declare-function project-roots "project" (project))
(declare-function project-root "project" (project))
(declare-function pulse-momentary-highlight-region "pulse" (start end &optional face))

(defcustom mdl-repl-program "mdl-repl"
  "The `mdl-repl' executable: a command on `exec-path' or an absolute path."
  :type 'string
  :group 'mdl)

(defcustom mdl-repl-arguments nil
  "Extra command-line arguments for `mdl-repl' (e.g. (\"--show-types\"))."
  :type '(repeat string)
  :group 'mdl)

(defcustom mdl-racket-program "racket"
  "Racket executable used by `mdl-repl' and `mdl-run-file'.
A bare name is looked up on `exec-path'."
  :type 'string
  :group 'mdl)

(defcustom mdl-racket-collection-path nil
  "MDL-Racket checkout to use instead of the installed `mdl' Racket package.
Passed as `--mdl-racket-path' to `mdl-repl' and as `-S' to Racket."
  :type '(choice (const :tag "Installed package" nil) directory)
  :group 'mdl)

;;;###autoload
(defcustom mdl-repl-project-root nil
  "Directory to use as the MDL REPL session root instead of the project root.
It is deliberately not a safe directory-local variable: the session root
bounds which files `:load' may read, so a checked-out project must not be
able to widen it without confirmation."
  :type '(choice (const :tag "Project root" nil) directory)
  :group 'mdl)

(defcustom mdl-repl-startup-timeout 60
  "Seconds to wait for a new MDL REPL to show its first prompt."
  :type 'number
  :group 'mdl)

(defcustom mdl-repl-command-timeout 30
  "Seconds to wait for reset, stop, and interrupt acknowledgements."
  :type 'number
  :group 'mdl)

(defcustom mdl-repl-pop-to-buffer t
  "When non-nil, display the REPL buffer after sending code to it."
  :type 'boolean
  :group 'mdl)

(defconst mdl-repl-prompt-regexp "^\\(?:MDL> \\|\\.\\.\\.  \\)"
  "Regexp matching the primary and continuation prompts of `mdl-repl'.")

(defvar-local mdl-repl--root nil
  "Session root (a directory name) of this REPL buffer.")

(defvar-local mdl-repl--state 'starting
  "REPL state, from the last prompt seen.
One of `starting', `idle', `continuation' or `busy'.")

;;;; Project roots

(defun mdl--project-root-of (dir)
  "Return the project.el root containing DIR, or nil."
  (when (fboundp 'project-current)
    (let ((pr (let ((default-directory dir)) (project-current nil dir))))
      (when pr
        (if (fboundp 'project-root)
            (project-root pr)
          ;; Emacs 27's project.el has only the (later obsolete) plural API.
          (with-no-warnings (car (project-roots pr))))))))

(defun mdl-repl-root ()
  "Return the canonical MDL session root for the current buffer."
  (file-name-as-directory
   (file-truename
    (or (and (derived-mode-p 'inferior-mdl-mode) mdl-repl--root)
        mdl-repl-project-root
        (mdl--project-root-of default-directory)
        default-directory))))

;;;; Process management

(defun mdl-repl--program ()
  "Return the absolute `mdl-repl' executable, or signal a helpful error."
  (or (if (file-name-absolute-p mdl-repl-program)
          (and (file-executable-p mdl-repl-program) mdl-repl-program)
        (executable-find mdl-repl-program))
      (user-error "Cannot find `%s'; install it (see integrations/emacs/README.md) or set `mdl-repl-program'"
                  mdl-repl-program)))

(defun mdl-repl--command-args (root)
  "Return `mdl-repl' arguments for a session rooted at ROOT."
  (append (list "--root" (directory-file-name root))
          (unless (equal mdl-racket-program "racket")
            (list "--racket" (or (executable-find mdl-racket-program) mdl-racket-program)))
          (when mdl-racket-collection-path
            (list "--mdl-racket-path" (expand-file-name mdl-racket-collection-path)))
          mdl-repl-arguments))

(defun mdl-repl--buffers ()
  "Return all live MDL REPL buffers."
  (seq-filter (lambda (b)
                (eq (buffer-local-value 'major-mode b) 'inferior-mdl-mode))
              (buffer-list)))

(defun mdl-repl--buffer-for-root (root)
  "Return the REPL buffer whose session root is ROOT, or nil."
  (seq-find (lambda (b) (equal (buffer-local-value 'mdl-repl--root b) root))
            (mdl-repl--buffers)))

(defun mdl-repl--live-p (buffer)
  "Return non-nil if BUFFER has a running REPL process."
  (and buffer (buffer-live-p buffer) (process-live-p (get-buffer-process buffer))))

(defun mdl-repl--new-buffer-name (root)
  "Return a buffer name identifying the REPL for ROOT."
  (let ((name (format "*mdl: %s*" (file-name-nondirectory (directory-file-name root)))))
    (if (let ((b (get-buffer name)))
          (and b (not (equal (buffer-local-value 'mdl-repl--root b) root))))
        (generate-new-buffer-name name)
      name)))

(defun mdl-repl--start (root)
  "Start an MDL REPL process for ROOT and return its buffer."
  (let* ((program (mdl-repl--program))
         (buffer (or (mdl-repl--buffer-for-root root)
                     (get-buffer-create (mdl-repl--new-buffer-name root)))))
    (unless (mdl-repl--live-p buffer)
      (with-current-buffer buffer
        (let ((inhibit-read-only t))
          (unless (bobp) (goto-char (point-max)) (insert "\n")))
        (let ((default-directory root)
              ;; Pipes, not a pty: mdl-repl reads plain lines, and SIGINT
              ;; reaches it through `interrupt-process'.
              (process-connection-type nil))
          (apply #'make-comint-in-buffer "mdl-repl" buffer program nil
                 (mdl-repl--command-args root)))
        (inferior-mdl-mode)
        (setq mdl-repl--root root
              mdl-repl--state 'starting)
        (let ((proc (get-buffer-process buffer)))
          (set-process-coding-system proc 'utf-8-unix 'utf-8-unix)
          (set-process-query-on-exit-flag proc nil))))
    buffer))

(defun mdl-repl--wait (buffer pred timeout what)
  "Process output of BUFFER's REPL until PRED is true or TIMEOUT seconds pass.
WHAT describes the awaited condition for error messages."
  (let ((proc (get-buffer-process buffer))
        (deadline (+ (float-time) timeout)))
    (while (and (not (with-current-buffer buffer (funcall pred)))
                (process-live-p proc)
                (< (float-time) deadline))
      (accept-process-output proc 0.05))
    (cond
     ((with-current-buffer buffer (funcall pred)) t)
     ((not (process-live-p proc))
      (display-buffer buffer)
      (user-error "MDL REPL exited while waiting for %s; see buffer %s" what (buffer-name buffer)))
     (t (user-error "Timed out waiting for %s in %s" what (buffer-name buffer))))))

(defun mdl-repl--idle-p ()
  "Non-nil when the current REPL buffer shows the primary prompt."
  (eq mdl-repl--state 'idle))

(defun mdl-repl--ensure (&optional root)
  "Return a running, idle REPL buffer for ROOT (default: current root)."
  (let* ((root (or root (mdl-repl-root)))
         (buffer (mdl-repl--buffer-for-root root)))
    (unless (mdl-repl--live-p buffer)
      (setq buffer (mdl-repl--start root))
      (mdl-repl--wait buffer #'mdl-repl--idle-p mdl-repl-startup-timeout "the MDL REPL to start"))
    buffer))

;;;; Prompt tracking

(defun mdl-repl--track-prompt (_output)
  "Update `mdl-repl--state' from the text before the process mark."
  (let ((proc (get-buffer-process (current-buffer))))
    (when proc
      (save-excursion
        (goto-char (process-mark proc))
        (let ((bol (line-beginning-position)))
          (cond
           ((and (= (- (point) bol) 5) (looking-back "^MDL> " bol))
            (setq mdl-repl--state 'idle))
           ((and (= (- (point) bol) 5) (looking-back "^\\.\\.\\.  " bol))
            (setq mdl-repl--state 'continuation))))))))

(defun mdl-repl--input-sender (proc string)
  "Send STRING typed in the REPL buffer to PROC and mark the REPL busy."
  (setq mdl-repl--state 'busy)
  (comint-simple-send proc string))

(defun mdl-repl--sentinel (proc event)
  "Report REPL process PROC termination EVENT in its buffer."
  (let ((buffer (process-buffer proc)))
    (when (buffer-live-p buffer)
      (with-current-buffer buffer
        (setq mdl-repl--state 'stopped)
        (let ((inhibit-read-only t))
          (save-excursion
            (goto-char (point-max))
            (unless (bolp) (insert "\n"))
            (insert (format "--- mdl-repl %s" event))))))))

;;;; Sending

(defun mdl-repl--echo (buffer text)
  "Show TEXT as input in REPL BUFFER, before any input the user is typing."
  (with-current-buffer buffer
    (let* ((proc (get-buffer-process buffer))
           (mark (process-mark proc))
           (inhibit-read-only t))
      (save-excursion
        (goto-char mark)
        (insert (propertize (concat text "\n")
                            'font-lock-face 'comint-highlight-input
                            'field 'input
                            'rear-nonsticky t))
        (set-marker mark (point))))))

(defun mdl-repl--assert-ready (buffer)
  "Signal a user error unless REPL BUFFER can accept an editor command now."
  (with-current-buffer buffer
    (pcase mdl-repl--state
      ('idle t)
      ('continuation
       (user-error "The MDL REPL has an incomplete form pending; finish it or press C-c C-c in %s"
                   (buffer-name buffer)))
      (_
       (user-error "The MDL REPL is busy (an evaluation is running or waiting for input); use C-c C-c to interrupt")))))

(defun mdl-repl--send-command (buffer line &optional echo)
  "Send command LINE to REPL BUFFER, echoing ECHO (default LINE)."
  (mdl-repl--assert-ready buffer)
  (with-current-buffer buffer
    (mdl-repl--echo buffer (or echo line))
    (setq mdl-repl--state 'busy)
    (process-send-string (get-buffer-process buffer) (concat line "\n")))
  (when mdl-repl-pop-to-buffer
    (display-buffer buffer))
  buffer)

(defun mdl-repl--json (object)
  "Encode OBJECT (an alist) as single-line JSON."
  (let ((json-encoding-pretty-print nil))
    (json-encode object)))

(defun mdl-repl--source-name ()
  "Source name for diagnostics of code from the current buffer."
  (or buffer-file-name (buffer-name)))

(defun mdl-repl-send-source (source &optional start)
  "Evaluate SOURCE (a string) from the current buffer in its project REPL.
START is the buffer position where SOURCE begins, for diagnostics."
  (when (string-blank-p source)
    (user-error "Nothing to evaluate"))
  (let* ((start (or start (point-min)))
         (descriptor
          `((source . ,source)
            (sourceName . ,(mdl-repl--source-name))
            (startLine . ,(save-excursion (save-restriction (widen) (line-number-at-pos start))))
            ;; Characters, not display columns: tabs count as one, like the reader.
            (startColumn . ,(save-excursion
                              (goto-char start)
                              (1+ (- start (line-beginning-position)))))))
         (buffer (mdl-repl--ensure)))
    (mdl-repl--send-command buffer (concat ":eval " (mdl-repl--json descriptor))
                            (string-trim-right source))))

;;;; Form extraction (shared MDL parser via mdl-repl)

(defun mdl--extract-form (which)
  "Locate an MDL form around point with the shared parser.
WHICH is \"--form-at\" or \"--form-before\".  Returns (START . END)."
  (let* ((program (mdl-repl--program))
         (offset (save-restriction (widen) (1- (point))))
         (source-buffer (current-buffer))
         ;; stderr goes to a file, so diagnostics (e.g. Node warnings) cannot
         ;; corrupt the JSON answer on stdout but are still reported.
         (errfile (make-temp-file "mdl-form-"))
         (result
          (unwind-protect
              (with-temp-buffer
                (let ((out (current-buffer))
                      (coding-system-for-write 'utf-8-unix)
                      (coding-system-for-read 'utf-8-unix))
                  (with-current-buffer source-buffer
                    (save-restriction
                      (widen)
                      (let ((status (call-process-region
                                     (point-min) (point-max) program
                                     nil (list out errfile) nil
                                     which (number-to-string offset))))
                        (unless (eq status 0)
                          (user-error "mdl-repl form extraction failed (exit %s): %s"
                                      status
                                      (string-trim
                                       (with-temp-buffer
                                         (insert-file-contents errfile)
                                         (buffer-string))))))))
                  (goto-char (point-min))
                  (let ((json-object-type 'alist) (json-false nil))
                    (json-read))))
            (delete-file errfile))))
    (if (alist-get 'ok result)
        (cons (1+ (alist-get 'start result)) (1+ (alist-get 'end result)))
      (user-error "%s" (or (alist-get 'reason result) "No MDL form found")))))

(defun mdl--flash (start end)
  "Briefly highlight START..END."
  (when (require 'pulse nil t)
    (pulse-momentary-highlight-region start end)))

(defun mdl--eval-range (start end)
  "Evaluate the buffer text START..END in the project REPL."
  (mdl--flash start end)
  (mdl-repl-send-source
   (save-restriction (widen) (buffer-substring-no-properties start end))
   start))

;;;; Commands

;;;###autoload
(defun mdl-repl (&optional root)
  "Start (or switch to) the MDL REPL of the current project.
With a prefix argument, prompt for the session ROOT directory."
  (interactive
   (list (when current-prefix-arg
           (file-name-as-directory
            (file-truename (read-directory-name "MDL session root: " nil nil t))))))
  (let ((buffer (mdl-repl--ensure root)))
    (pop-to-buffer buffer)
    (goto-char (point-max))
    buffer))

;;;###autoload
(defalias 'run-mdl #'mdl-repl)

;;;###autoload
(defun mdl-switch-to-repl ()
  "Switch to the MDL REPL of the current project, starting it if needed."
  (interactive)
  (mdl-repl))

;;;###autoload
(defun mdl-eval-region (start end)
  "Evaluate the region START..END exactly as selected."
  (interactive "r")
  (mdl--eval-range start end))

;;;###autoload
(defun mdl-eval-defun ()
  "Evaluate the top-level MDL form at point."
  (interactive)
  (let ((range (mdl--extract-form "--form-at")))
    (mdl--eval-range (car range) (cdr range))))

;;;###autoload
(defun mdl-eval-last-form ()
  "Evaluate the complete MDL object that ends before point."
  (interactive)
  (let ((range (mdl--extract-form "--form-before")))
    (mdl--eval-range (car range) (cdr range))))

;;;###autoload
(defun mdl-eval-buffer ()
  "Evaluate the whole buffer in the REPL (historical MDL source only)."
  (interactive)
  (when (mdl-lang-module-p)
    (user-error "This is a `#lang mdl' module, which cannot be evaluated in a persistent listener; use M-x mdl-run-file (C-c C-x)"))
  (save-restriction
    (widen)
    (mdl--eval-range (point-min) (point-max))))

;;;###autoload
(defun mdl-load-file (file)
  "Load the historical MDL FILE into the project REPL (like FLOAD)."
  (interactive
   (list (if (and buffer-file-name (derived-mode-p 'mdl-mode))
             buffer-file-name
           (read-file-name "Load MDL file: " nil nil t))))
  (let* ((file (file-truename (expand-file-name file)))
         (visiting (find-buffer-visiting file)))
    (when (and visiting (buffer-modified-p visiting))
      (if (y-or-n-p (format "Save %s before loading? " (buffer-name visiting)))
          (with-current-buffer visiting (save-buffer))
        (user-error "Not loading the unsaved file %s" file)))
    (when (with-temp-buffer
            (insert-file-contents file nil 0 256)
            (mdl-lang-module-p))
      (user-error "%s is a `#lang mdl' module; modules cannot be loaded into a persistent listener.  Use M-x mdl-run-file"
                  (file-name-nondirectory file)))
    (let* ((root (if (derived-mode-p 'inferior-mdl-mode)
                     mdl-repl--root
                   (mdl-repl-root)))
           (rel (file-relative-name file root)))
      (when (or (file-name-absolute-p rel) (string-prefix-p "../" rel))
        (user-error "%s is outside the REPL session root %s (set `mdl-repl-project-root' to change it)"
                    file root))
      (mdl-repl--send-command (mdl-repl--ensure root)
                              (concat ":load " (json-encode-string rel))))))

;;;###autoload
(defun mdl-interrupt ()
  "Interrupt the running evaluation in the project REPL.
At the prompt this discards an incomplete form."
  (interactive)
  (let ((buffer (if (derived-mode-p 'inferior-mdl-mode)
                    (current-buffer)
                  (mdl-repl--buffer-for-root (mdl-repl-root)))))
    (unless (mdl-repl--live-p buffer)
      (user-error "No MDL REPL is running for this project"))
    (if (eq (buffer-local-value 'mdl-repl--state buffer) 'idle)
        (message "MDL REPL: nothing to interrupt")
      (interrupt-process (get-buffer-process buffer)))))

(defun mdl-repl--interrupt-and-wait (buffer)
  "Interrupt BUFFER's REPL if it is not idle, and wait until it is."
  (unless (eq (buffer-local-value 'mdl-repl--state buffer) 'idle)
    (interrupt-process (get-buffer-process buffer))
    (mdl-repl--wait buffer #'mdl-repl--idle-p mdl-repl-command-timeout "the interrupted REPL")))

;;;###autoload
(defun mdl-reset-repl ()
  "Replace the project's MDL session with a new, clean one.
All global values and definitions of the old session are discarded."
  (interactive)
  (let* ((root (if (derived-mode-p 'inferior-mdl-mode) mdl-repl--root (mdl-repl-root)))
         (buffer (mdl-repl--buffer-for-root root)))
    (if (not (mdl-repl--live-p buffer))
        (mdl-repl root)
      (mdl-repl--interrupt-and-wait buffer)
      (mdl-repl--send-command buffer ":reset")
      (mdl-repl--wait buffer #'mdl-repl--idle-p mdl-repl-command-timeout "the new session")
      (message "MDL REPL: new session started for %s" root))))

;;;###autoload
(defun mdl-stop-repl ()
  "Shut down the project's MDL listener, keeping the transcript buffer."
  (interactive)
  (let* ((root (if (derived-mode-p 'inferior-mdl-mode) mdl-repl--root (mdl-repl-root)))
         (buffer (mdl-repl--buffer-for-root root)))
    (unless (mdl-repl--live-p buffer)
      (user-error "No MDL REPL is running for this project"))
    (let ((proc (get-buffer-process buffer)))
      (ignore-errors (mdl-repl--interrupt-and-wait buffer))
      (when (process-live-p proc)
        (process-send-string proc ":quit\n"))
      (let ((deadline (+ (float-time) mdl-repl-command-timeout)))
        (while (and (process-live-p proc) (< (float-time) deadline))
          (accept-process-output proc 0.05)))
      (when (process-live-p proc)
        ;; Closing stdin makes the listener exit; then make sure.
        (ignore-errors (process-send-eof proc))
        (sit-for 1)
        (when (process-live-p proc) (delete-process proc)))
      (message "MDL REPL stopped for %s" root))))

;;;###autoload
(defun mdl-run-file (file)
  "Run the `#lang mdl' module FILE standalone with Racket in a comint buffer.
Historical (FLOAD-mode) files are loaded into the REPL with `mdl-load-file'."
  (interactive
   (list (if (and buffer-file-name (derived-mode-p 'mdl-mode))
             buffer-file-name
           (read-file-name "Run #lang mdl file: " nil nil t))))
  (let* ((file (expand-file-name file))
         (visiting (find-buffer-visiting file)))
    (when (and visiting (buffer-modified-p visiting))
      (if (y-or-n-p (format "Save %s before running? " (buffer-name visiting)))
          (with-current-buffer visiting (save-buffer))
        (user-error "Not running the unsaved file %s" file)))
    (unless (with-temp-buffer
              (insert-file-contents file nil 0 256)
              (mdl-lang-module-p))
      (user-error "%s is not a `#lang mdl' module; load historical files with M-x mdl-load-file"
                  (file-name-nondirectory file)))
    (let* ((racket (or (executable-find mdl-racket-program)
                       (user-error "Cannot find Racket (`%s')" mdl-racket-program)))
           (name (format "mdl-run: %s" (file-name-nondirectory file)))
           (buffer (get-buffer-create (format "*%s*" name)))
           (default-directory (file-name-directory file))
           (process-connection-type nil))
      (when (comint-check-proc buffer)
        (user-error "%s is already running" (buffer-name buffer)))
      (with-current-buffer buffer
        (let ((inhibit-read-only t)) (erase-buffer)))
      (apply #'make-comint-in-buffer name buffer racket nil
             (append (when mdl-racket-collection-path
                       (list "-S" (expand-file-name mdl-racket-collection-path)))
                     (list file)))
      (with-current-buffer buffer
        (set-process-coding-system (get-buffer-process buffer) 'utf-8-unix 'utf-8-unix))
      (pop-to-buffer buffer)
      buffer)))

;;;; Mode

(defvar inferior-mdl-mode-map
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map comint-mode-map)
    (define-key map (kbd "C-c C-l") #'mdl-load-file)
    (define-key map (kbd "C-c C-k") #'mdl-reset-repl)
    (define-key map (kbd "C-c C-q") #'mdl-stop-repl)
    (define-key map (kbd "C-c C-d") #'mdl-repl-send-eof)
    map)
  "Keymap for `inferior-mdl-mode'.")

(defun mdl-repl-send-eof ()
  "Send end-of-file to an MDL program that is waiting for input.
This sends the REPL's `:eof' control line; the REPL itself keeps running."
  (interactive)
  (let ((proc (get-buffer-process (current-buffer))))
    (unless (process-live-p proc) (user-error "No MDL REPL process"))
    (if (eq mdl-repl--state 'busy)
        (process-send-string proc ":eof\n")
      (user-error "No MDL program is running; use :quit or C-c C-q to stop the REPL"))))

(defconst mdl-repl--error-regexp-alist
  '(("^\\*\\* {3}at \\([^<\n][^:\n]*\\):\\([0-9]+\\)\\(?::\\([0-9]+\\)\\)?$" 1 2 3 2))
  "Locations of MDL diagnostics printed by `mdl-repl'.")

(define-derived-mode inferior-mdl-mode comint-mode "Inferior MDL"
  "Major mode for the interactive MDL listener (`mdl-repl').

Type MDL forms at the `MDL> ' prompt; incomplete forms continue at `...  '.
REPL commands such as :help, :load, :reset and :quit are typed in column 0.
\\<inferior-mdl-mode-map>
\\[comint-interrupt-subjob] interrupts an evaluation, \\[mdl-reset-repl] starts a clean session,
\\[mdl-stop-repl] stops the listener, \\[mdl-repl-send-eof] sends EOF to a program.

\\{inferior-mdl-mode-map}"
  :syntax-table mdl-mode-syntax-table
  (setq-local comint-prompt-regexp mdl-repl-prompt-regexp)
  (setq-local comint-prompt-read-only t)
  (setq-local comint-use-prompt-regexp t)
  (setq-local comint-input-sender #'mdl-repl--input-sender)
  (setq-local comint-process-echoes nil)
  (setq-local syntax-propertize-function #'mdl-syntax-propertize)
  (setq-local font-lock-defaults '(mdl-font-lock-keywords nil t))
  (add-hook 'comint-output-filter-functions #'mdl-repl--track-prompt nil t)
  (setq-local compilation-error-regexp-alist mdl-repl--error-regexp-alist)
  ;; Listener columns count characters (a tab is one column).
  (setq-local compilation-error-screen-columns nil)
  (compilation-shell-minor-mode 1)
  (let ((proc (get-buffer-process (current-buffer))))
    (when proc (set-process-sentinel proc #'mdl-repl--sentinel))))

(provide 'inferior-mdl-mode)
;;; inferior-mdl-mode.el ends here
