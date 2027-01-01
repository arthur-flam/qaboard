import { OverlayToaster, Position } from "@blueprintjs/core";
import "./toaster.css";
import { isHandledMessage } from "./api/http";
import { isOutageMessage, showIfHealthy } from "./serverStatus";

// Since @blueprintjs/core@6 (React 18+ rendering), creating a toaster is async
const container = document.createElement("div");
document.body.appendChild(container);
const toasterPromise = OverlayToaster.create({
    position: Position.BOTTOM,
    className: "qa-toaster",
}, { container });
// In full screen browsers show only that element, e.g. an image viewer: the messages go in it
const shows_children = element => !!element && !/^(video|img|canvas|iframe|embed|object)$/i.test(element.tagName);
document.addEventListener("fullscreenchange", () => {
    const shown = document.fullscreenElement;
    (shows_children(shown) ? shown : document.body).appendChild(container);
});

// What backends answer to signed-out users (older ones: "You need to be logged-in..."). 401 answers get one toast,
// with a "Sign in" button (see components/authentication/login.jsx): we skip the toasts of each action that repeat it.
const LOGIN_REQUIRED_ERRORS = ["You need to be logged-in to do this.", "Sign in to do this."];
const LOGIN_TOAST_KEY = "login-required"; // the key of its toast

export const toaster = {
    show: (props, key) => {
        const message = props?.message;
        if (key !== LOGIN_TOAST_KEY && typeof message === 'string' && (LOGIN_REQUIRED_ERRORS.some(sentence => message.includes(sentence)) || isHandledMessage(message))) {
            if (isOutageMessage(message)) showIfHealthy(key ?? message, () => toaster.show(props, key));
            return Promise.resolve();
        }
        return toasterPromise.then(toaster => toaster.show(props, key));
    },
    dismiss: key => toasterPromise.then(toaster => toaster.dismiss(key)),
    clear: () => toasterPromise.then(toaster => toaster.clear()),
};
