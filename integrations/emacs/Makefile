# Emacs integration checks. Run `npm run build` at the repository root first
# (the live tests use packages/mdl-repl/dist/mdl-repl.js).
EMACS ?= emacs
BATCH = $(EMACS) --batch -Q -L . -L tests

.PHONY: all compile test test-offline test-live test-eglot clean

all: compile test

compile:
	$(BATCH) --eval '(setq byte-compile-error-on-warn t)' \
	  -f batch-byte-compile mdl-mode.el inferior-mdl-mode.el
	rm -f mdl-mode.elc inferior-mdl-mode.elc

test: compile test-offline test-live test-eglot

test-offline:
	$(BATCH) -l tests/mdl-mode-test.el -f ert-run-tests-batch-and-exit

test-live:
	$(BATCH) -l tests/inferior-mdl-mode-test.el -f ert-run-tests-batch-and-exit

# Skipped unless Eglot is installed (set EMACS_PACKAGE_DIR to an ELPA directory
# containing it).
test-eglot:
	$(EMACS) --batch -Q \
	  --eval '(when (getenv "EMACS_PACKAGE_DIR") (require (quote package)) (setq package-user-dir (getenv "EMACS_PACKAGE_DIR")) (package-initialize))' \
	  -L . -L tests -l cl-lib -l tests/mdl-eglot-test.el -f ert-run-tests-batch-and-exit

clean:
	rm -f *.elc tests/*.elc
