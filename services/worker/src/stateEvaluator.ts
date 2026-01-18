type State = "UP" | "DOWN";

interface StateInput {
  currentState: State;
  consecutiveSuccesses: number;
  consecutiveFailures: number;
  isSuccess: boolean;
}

export function evaluateState(input: StateInput) {
  let {
    currentState,
    consecutiveSuccesses,
    consecutiveFailures,
    isSuccess
  } = input;

  if (isSuccess) {
    consecutiveSuccesses += 1;
    consecutiveFailures = 0;
  } else {
    consecutiveFailures += 1;
    consecutiveSuccesses = 0;
  }

  let newState = currentState;

  if (currentState === "UP" && consecutiveFailures >= 3) {
    newState = "DOWN";
  }

  if (currentState === "DOWN" && consecutiveSuccesses >= 2) {
    newState = "UP";
  }

  return {
    newState,
    consecutiveSuccesses,
    consecutiveFailures,
    stateChanged: newState !== currentState
  };
}
