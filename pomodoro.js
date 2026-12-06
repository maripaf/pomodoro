var _counter = 0;
var _pomodoro = false;
var _pause = true;

var default_durations = {
  work: 25,
  short_break: 5,
  long_break: 15,
  cycles_before_long_break: 4,
};
var durations = { ...default_durations };
var duration_storage_key = "pomodoroDurations";
var subscription_storage_key = "pomodoroPushSubscriptionId";
var push_backend_url = "https://pomodoro-push.YOUR_SUBDOMAIN.workers.dev";
var audio_context = null;
var sound_status = document.getElementById("sound_status");

var _timer = 0 * 60;
var _ends_at = null;
var countdown = setInterval(get_counter, 1000);

var il_work = document.getElementById("work");
var il_short_break = document.getElementById("short_break");
var il_long_break = document.getElementById("long_break");
var customize_menu = document.querySelector(".app-menu details");
var customize_button = document.getElementById("customize_button");
var customize_dialog = document.getElementById("customize_dialog");
var close_customize = document.getElementById("close_customize");
var duration_form = document.getElementById("duration_form");
var duration_message = document.getElementById("duration_message");
var notification_status = document.getElementById("notification_status");

function is_valid_durations(value) {
  return (
    value &&
    typeof value === "object" &&
    Number.isSafeInteger(value.work) &&
    value.work > 0 &&
    Number.isSafeInteger(value.short_break) &&
    value.short_break > 0 &&
    Number.isSafeInteger(value.long_break) &&
    value.long_break > 0 &&
    Number.isSafeInteger(value.cycles_before_long_break) &&
    value.cycles_before_long_break > 0
  );
}

function load_durations() {
  try {
    var saved_durations = localStorage.getItem(duration_storage_key);
    if (saved_durations === null) {
      return;
    }

    var stored_durations = JSON.parse(saved_durations);
    if (!stored_durations || typeof stored_durations !== "object") {
      throw new Error("Saved durations are invalid.");
    }

    var parsed_durations = { ...default_durations, ...stored_durations };
    if (!is_valid_durations(parsed_durations)) {
      throw new Error("Saved durations are invalid.");
    }

    durations = parsed_durations;
  } catch (error) {
    console.error("Could not load saved durations.", error);
    duration_message.textContent =
      "Could not load saved durations. Using the defaults.";
  }
}

load_durations();
document.getElementById("work_duration").value = durations.work;
document.getElementById("short_break_duration").value = durations.short_break;
document.getElementById("long_break_duration").value = durations.long_break;
document.getElementById("cycles_before_long_break").value =
  durations.cycles_before_long_break;

customize_button.addEventListener("click", function () {
  customize_menu.open = false;
  customize_dialog.showModal();
});

close_customize.addEventListener("click", function () {
  customize_dialog.close();
});

duration_form.addEventListener("submit", function (event) {
  event.preventDefault();

  var updated_durations = {
    work: Number(document.getElementById("work_duration").value),
    short_break: Number(
      document.getElementById("short_break_duration").value
    ),
    long_break: Number(document.getElementById("long_break_duration").value),
    cycles_before_long_break: Number(
      document.getElementById("cycles_before_long_break").value
    ),
  };

  if (!is_valid_durations(updated_durations)) {
    duration_message.textContent =
      "Enter a whole number above 0 for each setting.";
    return;
  }

  durations = updated_durations;
  try {
    localStorage.setItem(duration_storage_key, JSON.stringify(durations));
    customize_dialog.close();
  } catch (error) {
    console.error("Could not save durations.", error);
    duration_message.textContent =
      "Settings updated for this session, but could not be saved.";
  }
});

var work_content;
var short_break_content;
var long_break_content;

function enable_sound() {
  if (!audio_context) {
    var AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      console.error("Timer sounds are not supported by this browser.");
      sound_status.textContent =
        "Timer sounds are not supported by this browser.";
      return;
    }

    try {
      audio_context = new AudioContextClass();
    } catch (error) {
      console.error("Could not initialize timer sounds.", error);
      sound_status.textContent = "Timer sounds could not be enabled.";
      return;
    }
  }

  if (audio_context.state === "suspended") {
    audio_context.resume().catch(function (error) {
      console.error("Could not enable timer sounds.", error);
      sound_status.textContent = "Timer sounds could not be enabled.";
    });
  }
}

function sync_remote_timer(action) {
  if (push_backend_url.includes("YOUR_SUBDOMAIN")) {
    if (action === "start") {
      notification_status.textContent =
        "Background alerts are not configured yet.";
    }
    return;
  }

  window.OneSignalDeferred = window.OneSignalDeferred || [];
  window.OneSignalDeferred.push(async function (OneSignal) {
    if (!OneSignal.User || !OneSignal.User.PushSubscription) {
      notification_status.textContent =
        "OneSignal could not initialize. Reload the page and try again.";
      return;
    }

    var subscription_id = OneSignal.User.PushSubscription.id;
    if (!subscription_id) {
      try {
        subscription_id = localStorage.getItem(subscription_storage_key);
      } catch (error) {
        console.error("Could not read the saved push subscription ID.", error);
        notification_status.textContent =
          "Could not access saved notification settings.";
        return;
      }
    }

    if (!subscription_id) {
      if (action === "start") {
        notification_status.textContent =
          "Tap the notification bell to enable background alerts.";
      }
      return;
    }

    if (action === "start") {
      try {
        localStorage.setItem(subscription_storage_key, subscription_id);
      } catch (error) {
        console.error("Could not save push subscription ID.", error);
      }
    }

    var payload = {
      action: action,
      subscriptionId: subscription_id,
    };

    if (action === "start") {
      payload.phase = _pomodoro
        ? "work"
        : _counter % durations.cycles_before_long_break > 0
        ? "short_break"
        : "long_break";
      payload.remainingSeconds = _timer;
      payload.workCount = _counter;
      payload.durations = durations;
      payload.notifyWhenHidden = document.hidden;
    }

    try {
      var response = await fetch(push_backend_url + "/api/timer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      if (!response.ok) {
        throw new Error("Timer backend returned HTTP " + response.status);
      }
      notification_status.textContent =
        action === "start"
          ? "Background alerts are ready."
          : "Background alerts are paused.";
    } catch (error) {
      console.error("Could not update the background timer.", error);
      notification_status.textContent =
        "Could not update background alerts. Check your connection.";
    }
  });
}

function play_completion_sound(work_finished) {
  if (!audio_context || audio_context.state !== "running") {
    return;
  }

  try {
    var oscillator = audio_context.createOscillator();
    var volume = audio_context.createGain();
    var start_time = audio_context.currentTime;

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(
      work_finished ? 880 : 660,
      start_time
    );
    volume.gain.setValueAtTime(0.0001, start_time);
    volume.gain.exponentialRampToValueAtTime(0.2, start_time + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start_time + 0.5);

    oscillator.connect(volume);
    volume.connect(audio_context.destination);
    oscillator.start(start_time);
    oscillator.stop(start_time + 0.5);
  } catch (error) {
    console.error("Could not play the timer completion sound.", error);
    sound_status.textContent = "Timer sound could not be played.";
  }
}

function set_countdown() {
  if (!_pomodoro) {
    _counter = _counter + 1;
    _timer = durations.work * 60;
    _pomodoro = true;
  } else if (_counter % durations.cycles_before_long_break > 0) {
    _timer = durations.short_break * 60;
    _pomodoro = false;
  } else {
    _timer = durations.long_break * 60;
    _pomodoro = false;
  }
}

function update_status() {
  if (_counter === 0) {
    work_content = "<button>work</button>";
    short_break_content = "<button>short break</button>";
    long_break_content = "<button>long break</button>";
  } else if (_pomodoro) {
    work_content = '<button class="workActive">work</button>';
    short_break_content = "<button>short break</button>";
    long_break_content = "<button>long break</button>";
  } else {
    work_content = "<button>work</button>";
    if (_counter % durations.cycles_before_long_break > 0) {
      short_break_content = '<button class="workActive">short break</button>';
    } else {
      long_break_content = '<button class="workActive">long break</button>';
    }
  }

  il_work.innerHTML = work_content;
  il_short_break.innerHTML = short_break_content;
  il_long_break.innerHTML = long_break_content;
}

function get_counter() {
  if (!_pause && _ends_at !== null) {
    var now = Date.now();
    var completed_phase = null;

    while (_ends_at <= now) {
      if (_counter > 0) {
        completed_phase = _pomodoro;
      }
      set_countdown();
      _ends_at += _timer * 1000;
    }

    if (completed_phase !== null) {
      play_completion_sound(completed_phase);
    }

    _timer = Math.ceil((_ends_at - now) / 1000);
    if (completed_phase !== null) {
      sync_remote_timer("start");
    }
  }

  let min = Math.floor(_timer / 60);
  let sec = _timer % 60;
  let sec_string = sec < 10 ? "0" + sec.toString() : sec.toString();

  update_status();
  document.getElementById("countdown").innerHTML =
    min.toString() + ":" + sec_string;

  document.getElementById("pause").innerHTML = _pause ? "START" : "PAUSE";

  document.getElementById("status_text").innerHTML =
    _counter == 0 ? "" : _pomodoro ? "It is time to focus!" : "Take a break!";

  document.getElementById("next_status").innerHTML = !_pomodoro
    ? "work"
    : _counter % durations.cycles_before_long_break > 0
    ? "short break"
    : "long break";
}

function start_pause_pomodoro() {
  if (_pause) {
    if (_timer === 0) {
      set_countdown();
    }
    _ends_at = Date.now() + _timer * 1000;
    _pause = false;
    enable_sound();
    sync_remote_timer("start");
  } else {
    get_counter();
    _pause = true;
    _ends_at = null;
    sync_remote_timer("stop");
  }

  get_counter();
}

function reset() {
  _timer = 0;
  _ends_at = null;
  _counter = 0;
  _pomodoro = false;
  _pause = true;
  sync_remote_timer("stop");
  get_counter();
}

document.addEventListener("visibilitychange", function () {
  if (!_pause) {
    get_counter();
    sync_remote_timer("start");
  }
});
